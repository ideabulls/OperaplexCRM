// Phase 2 (spec v1.0) insight tools, added to the Phase 1 tool list by
// tools.js. Read-only, like every tool: they run in the same read-only
// transaction with the same visibility, demo, masking and record-access rules.
//   PR 1: whoami, data_quality_report

module.exports = function insightTools(h) {
  const { U, P, see } = h;

  // ---- whoami ------------------------------------------------------------------
  const whoami = {
    name: 'whoami',
    title: 'Who am I connected as',
    description: 'This connection\'s user, roles, what it may see (all records or only own leads; contact details shown or masked), the contract version, today\'s date in Africa/Lagos, when the CRM last changed, and the rate limits. Call it to explain why fields are masked or a record is not visible.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(ctx) {
      const last = (await ctx.q(`SELECT max(at) AS at FROM audit_log`))[0];
      const a = ctx.auth || {};
      const conn = a.connection || {};
      const user = a.user || {};
      const data = {
        user: U.person(user.id, user.full_name, user.initials),
        roles: (a.roles || []).slice().sort(),
        connection: { id: conn.id || null, name: conn.name || '', created_at: U.iso(conn.created_at) },
        visibility: ctx.isAdmin ? 'all_records' : 'own_leads_only',
        contact_details: ctx.contacts ? 'shown' : 'masked',
        contact_details_note: ctx.contacts
          ? 'Full emails, phone numbers and social links are shown.'
          : 'Emails, phone numbers and social links are masked for this connection, also inside notes. Only the Superadmin can change this in Connected AI apps.',
        include_demo_default: false,
        contract: U.CONTRACT,
        today: U.todayLagos(),
        time_zone: U.BUSINESS_TZ,
        server_time: U.iso(new Date()),
        data_last_changed_at: last && last.at ? U.iso(last.at) : null,
        limits: { ...(ctx.limits || {}) },
      };
      return { data, rows: 1 };
    },
  };

  // ---- data_quality_report -------------------------------------------------------
  const SAMPLE = 20;
  const STALE_DAYS = 30; // decision 6
  const OPEN_LEAD = `l.status NOT IN ('Converted', 'Lost', 'Disqualified')`;
  const OPEN_DEAL = `d.stage NOT IN ('Lost', 'Invoice Paid')`;
  const blank = (col) => `coalesce(btrim(${col}), '') = ''`;
  const PHONE_KEY = (col) => `CASE WHEN length(regexp_replace(coalesce(${col}, ''), '\\D', '', 'g')) >= 9 THEN right(regexp_replace(${col}, '\\D', '', 'g'), 9) END`;

  // One check: count, problem rate over its base, up to 20 samples.
  async function check(ctx, key, label, entity, base, sql, values = []) {
    const rows = await ctx.q(`SELECT id, name, count(*) OVER () AS n FROM (${sql}) x ORDER BY id LIMIT ${SAMPLE}`, values);
    const count = rows.length ? Number(rows[0].n) : 0;
    rows.forEach((r) => see(ctx, entity, r.id));
    return {
      key, label, entity, count, out_of: base,
      rate_pct: base ? Math.round((count / base) * 1000) / 10 : 0,
      sample: rows.map((r) => ({ id: Number(r.id), name: r.name || '' })),
    };
  }

  const data_quality_report = {
    name: 'data_quality_report',
    title: 'Data quality report',
    needs: 'team',
    description: 'How far the CRM\'s numbers can be trusted (Admin or Superadmin connections). For each check: how many active records have the problem, out of how many, and up to 20 sample ids: missing email, phone or country; possible duplicates (same email, or same last 9 phone digits, across the Database Pool and leads); leads with no owner; open leads with no action for 30 days or no next action; open deals worth 0. Demo records are counted separately and never as problems. trust is good (every problem under 10% of records), fair (under 25%) or poor, with one sentence to repeat before quoting figures.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['all', 'pool', 'leads', 'deals'], default: 'all', description: 'Which records to check' },
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      if (!ctx.isAdmin) throw new U.ToolError('FORBIDDEN', 'data_quality_report needs an Admin or Superadmin connection');
      const scope = args.scope;
      const today = U.todayLagos();
      const want = (s) => scope === 'all' || scope === s;
      const base = (await ctx.q(`SELECT
          (SELECT count(*)::int FROM db_records WHERE NOT is_demo) AS pool,
          (SELECT count(*)::int FROM leads WHERE NOT is_demo) AS leads,
          (SELECT count(*)::int FROM leads l WHERE NOT l.is_demo AND ${OPEN_LEAD}) AS open_leads,
          (SELECT count(*)::int FROM deals d WHERE NOT d.is_demo AND ${OPEN_DEAL}) AS open_deals,
          (SELECT count(*)::int FROM db_records WHERE is_demo) AS demo_pool,
          (SELECT count(*)::int FROM leads WHERE is_demo) AS demo_leads,
          (SELECT count(*)::int FROM deals WHERE is_demo) AS demo_deals,
          (SELECT count(*)::int FROM todos WHERE is_demo) AS demo_tasks,
          (SELECT count(*)::int FROM db_records WHERE email_opt_out AND NOT is_demo) AS opted_pool,
          (SELECT count(*)::int FROM leads WHERE email_opt_out AND NOT is_demo) AS opted_leads`))[0];

      const checks = [];
      if (want('pool')) {
        for (const [col, what] of [['email', 'email'], ['phone', 'phone'], ['country', 'country']]) {
          checks.push(await check(ctx, `pool_missing_${what}`, `Database Pool contacts with no ${what}`, 'pool', base.pool,
            `SELECT id, name FROM db_records WHERE NOT is_demo AND ${blank(col)}`));
        }
      }
      if (want('leads')) {
        for (const [col, what] of [['email', 'email'], ['phone', 'phone'], ['country', 'country']]) {
          checks.push(await check(ctx, `leads_missing_${what}`, `Leads with no ${what}`, 'lead', base.leads,
            `SELECT id, name FROM leads WHERE NOT is_demo AND ${blank(col)}`));
        }
        checks.push(await check(ctx, 'leads_no_owner', 'Leads with no owner', 'lead', base.leads,
          `SELECT l.id, l.name FROM leads l WHERE NOT l.is_demo AND NOT EXISTS (SELECT 1 FROM lead_owners o WHERE o.lead_id = l.id)`));
        const p = new P();
        const t = p.add(today);
        checks.push(await check(ctx, 'leads_stale', `Open leads with no action for ${STALE_DAYS} days`, 'lead', base.open_leads,
          `SELECT l.id, l.name FROM leads l WHERE NOT l.is_demo AND ${OPEN_LEAD}
             AND coalesce((SELECT max(a.action_date) FROM lead_actions a WHERE a.lead_id = l.id), l.created_at)
                 < (${t}::date - ${STALE_DAYS}) AT TIME ZONE '${U.BUSINESS_TZ}'`, p.values));
        checks.push(await check(ctx, 'leads_no_next_action', 'Open leads with no next action', 'lead', base.open_leads,
          `SELECT l.id, l.name FROM leads l WHERE NOT l.is_demo AND ${OPEN_LEAD}
             AND ${blank(`(SELECT a.next_action FROM lead_actions a WHERE a.lead_id = l.id ORDER BY a.action_date DESC, a.id DESC LIMIT 1)`)}`));
      }
      if (want('deals')) {
        checks.push(await check(ctx, 'deals_zero_value', 'Open deals worth 0', 'deal', base.open_deals,
          `SELECT d.id, coalesce(nullif(d.title, ''), l.name, '') AS name FROM deals d LEFT JOIN leads l ON l.id = d.lead_id
           WHERE NOT d.is_demo AND ${OPEN_DEAL} AND d.value = 0`));
      }

      // Duplicates (decision 5): same email ignoring capitals, or same last 9
      // phone digits, across pool and leads. A pool contact and the lead it was
      // converted into are one person, not a duplicate.
      let duplicates = null;
      if (want('pool') || want('leads')) {
        const parts = [];
        if (want('pool')) parts.push(`SELECT 'pool' AS entity, id, name, lower(btrim(email)) AS em, ${PHONE_KEY('phone')} AS ph, converted_lead_id AS link FROM db_records WHERE NOT is_demo`);
        if (want('leads')) parts.push(`SELECT 'lead', id, name, lower(btrim(email)), ${PHONE_KEY('phone')}, id FROM leads WHERE NOT is_demo`);
        const groups = await ctx.q(`
          WITH r AS (${parts.join(' UNION ALL ')}),
          k AS (SELECT entity, id, name, coalesce(link, -id - CASE WHEN entity = 'pool' THEN 1000000000 ELSE 0 END) AS person, 'email' AS kind, em AS key FROM r WHERE em <> '' AND em IS NOT NULL
                UNION ALL
                SELECT entity, id, name, coalesce(link, -id - CASE WHEN entity = 'pool' THEN 1000000000 ELSE 0 END), 'phone', ph FROM r WHERE ph IS NOT NULL),
          g AS (SELECT kind, key, json_agg(json_build_object('entity', entity, 'id', id, 'name', name) ORDER BY entity, id) AS recs
                FROM k GROUP BY kind, key HAVING count(DISTINCT person) > 1)
          SELECT kind, recs, count(*) OVER () AS n FROM g ORDER BY kind, recs::text LIMIT ${SAMPLE}`);
        const n = groups.length ? Number(groups[0].n) : 0;
        groups.forEach((g) => g.recs.forEach((x) => see(ctx, x.entity, x.id)));
        const recCount = (want('pool') ? base.pool : 0) + (want('leads') ? base.leads : 0);
        duplicates = {
          key: 'possible_duplicates', label: 'Possible duplicate people (same email or phone)', entity: 'pool_and_leads',
          count: n, out_of: recCount, rate_pct: recCount ? Math.round((n / recCount) * 1000) / 10 : 0,
          sample: groups.map((g) => ({ matched_on: g.kind, records: g.recs.map((x) => ({ entity: x.entity, id: Number(x.id), name: x.name || '' })) })),
        };
        checks.push(duplicates);
      }

      const worst = checks.reduce((w, c) => (!w || c.rate_pct > w.rate_pct ? c : w), null);
      const maxRate = worst ? worst.rate_pct : 0;
      const trust = maxRate < 10 ? 'good' : maxRate < 25 ? 'fair' : 'poor';
      const sentence = !worst || worst.count === 0
        ? 'Good: no data problems found in the checked records.'
        : `${trust[0].toUpperCase() + trust.slice(1)}: ${worst.rate_pct}% of the checked records have this problem: ${worst.label.toLowerCase()} (${worst.count} of ${worst.out_of}).`;
      const data = {
        scope,
        trust,
        trust_note: sentence,
        checks,
        top_problems: checks.filter((c) => c.count > 0).sort((a, b) => b.rate_pct - a.rate_pct).slice(0, 3).map((c) => ({ key: c.key, label: c.label, count: c.count, rate_pct: c.rate_pct })),
        demo_records: { pool: base.demo_pool, leads: base.demo_leads, deals: base.demo_deals, tasks: base.demo_tasks },
        opted_out: { pool: base.opted_pool, leads: base.opted_leads },
        thresholds: { good_below_pct: 10, fair_below_pct: 25, stale_lead_days: STALE_DAYS },
      };
      return { data, rows: checks.reduce((s, c) => s + c.sample.length, 0) };
    },
  };

  return [whoami, data_quality_report];
};
