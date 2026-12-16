// Phase 2 (spec v1.0) insight tools, added to the Phase 1 tool list by
// tools.js. Read-only, like every tool: they run in the same read-only
// transaction with the same visibility, demo, masking and record-access rules.
//   PR 1: whoami, data_quality_report
//   PR 2: trend_series, funnel_report

module.exports = function insightTools(h) {
  const { U, P, see, notDemo, leadVisible, taskVisible } = h;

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

  // ---- shared by trend_series and funnel_report ----------------------------------
  const TZ = U.BUSINESS_TZ;
  const INCLUDE_DEMO = { type: 'boolean', default: false, description: 'Also count records tagged Demo; default false' };
  // Lead and deal wins/losses, in the exact wording routes/deals.js writes (as ceo_brief).
  const WON = `((ev.event_type = 'Stage' AND ev.detail LIKE '%→ Invoice Paid%') OR (ev.event_type = 'Created' AND ev.detail LIKE '%— Invoice Paid ·%'))`;
  const LOST = `((ev.event_type = 'Stage' AND ev.detail LIKE '%→ Lost%') OR (ev.event_type = 'Created' AND ev.detail LIKE '%— Lost ·%'))`;
  const pct = (num, den) => (num == null || den == null || den === 0 ? null : Math.round((num / den) * 1000) / 10);

  async function userPerson(ctx, id) {
    const u = (await ctx.q(`SELECT id, full_name, initials FROM users WHERE id = $1`, [id]))[0];
    if (!u) throw new U.ToolError('NOT_FOUND', `user ${id} was not found`, 'owner_id');
    return U.person(u.id, u.full_name, u.initials);
  }

  // ---- trend_series --------------------------------------------------------------
  const METRICS = ['new_pool', 'new_leads', 'leads_converted', 'leads_lost', 'deals_created', 'deals_won', 'deals_lost', 'cash_collected', 'tasks_completed'];
  const MAX_PERIODS = { week: 26, month: 12 };

  function addMonths(firstOfMonth, k) {
    const d = new Date(firstOfMonth + 'T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth() + k);
    return d.toISOString().slice(0, 10);
  }
  // Periods oldest first, the last one holding today. Weeks run Monday to
  // Sunday (decision 4), months from the 1st; both on Lagos days.
  function periodList(interval, n, today) {
    const out = [];
    if (interval === 'week') {
      const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7;
      const cur = U.addDays(today, -dow);
      for (let i = n - 1; i >= 0; i--) {
        const start = U.addDays(cur, -7 * i);
        out.push({ start, end: U.addDays(start, 6) });
      }
    } else {
      const cur = today.slice(0, 8) + '01';
      for (let i = n - 1; i >= 0; i--) {
        const start = addMonths(cur, -i);
        out.push({ start, end: U.addDays(addMonths(start, 1), -1) });
      }
    }
    return out;
  }

  // Returns rows { k: 'YYYY-MM-DD' period start, [cur], v } for one metric.
  function metricQuery(ctx, metric, args, unit, s, e, ownerId) {
    const p = new P();
    const S = p.add(s), E = p.add(e);
    const bucket = (col) => `to_char(date_trunc('${unit}', (${col}) AT TIME ZONE '${TZ}'), 'YYYY-MM-DD')`;
    const own = (leadCol) => (ownerId ? `${leadCol} IN (SELECT lead_id FROM lead_owners WHERE user_id = ${p.add(ownerId)})` : 'true');
    const demoRow = (table) => (args.include_demo ? 'true' : `a.row_id NOT IN (SELECT id::text FROM ${table} WHERE is_demo)`);
    switch (metric) {
      case 'new_pool':
        return [`SELECT ${bucket('r.created_at')} AS k, count(*)::int AS v FROM db_records r
                 WHERE r.created_at >= ${S} AND r.created_at < ${E} AND ${notDemo(args, 'r')}
                   AND ${ownerId ? `r.added_by = ${p.add(ownerId)}` : 'true'} GROUP BY 1`, p.values];
      case 'new_leads':
        return [`SELECT ${bucket('l.created_at')} AS k, count(*)::int AS v FROM leads l
                 WHERE l.created_at >= ${S} AND l.created_at < ${E} AND ${notDemo(args, 'l')}
                   AND ${leadVisible(ctx, p, 'l.id')} AND ${own('l.id')} GROUP BY 1`, p.values];
      case 'leads_converted':
      case 'leads_lost': {
        const st = metric === 'leads_converted' ? 'Converted' : 'Lost';
        const vis = ctx.isAdmin ? 'true' : `a.row_id::bigint IN (SELECT lead_id FROM lead_owners WHERE user_id = ${p.add(ctx.userId)})`;
        return [`SELECT ${bucket('a.at')} AS k, count(DISTINCT a.row_id)::int AS v FROM audit_log a
                 WHERE a.table_name = 'leads_all' AND a.at >= ${S} AND a.at < ${E} AND ${vis} AND ${demoRow('leads_all')}
                   AND ${own('a.row_id::bigint')}
                   AND a.after->>'status' = '${st}'
                   AND (a.action = 'insert' OR a.before->>'status' IS DISTINCT FROM a.after->>'status')
                 GROUP BY 1`, p.values];
      }
      case 'deals_created':
        return [`SELECT ${bucket('d.created_at')} AS k, count(*)::int AS v FROM deals d
                 WHERE d.created_at >= ${S} AND d.created_at < ${E} AND ${notDemo(args, 'd')}
                   AND ${leadVisible(ctx, p, 'd.lead_id')} AND ${own('d.lead_id')} GROUP BY 1`, p.values];
      case 'deals_won':
      case 'deals_lost':
        return [`SELECT ${bucket('ev.created_at')} AS k, count(*)::int AS v FROM deal_events ev JOIN deals d ON d.id = ev.deal_id
                 WHERE ev.created_at >= ${S} AND ev.created_at < ${E} AND ${metric === 'deals_won' ? WON : LOST}
                   AND ${notDemo(args, 'd')} AND ${leadVisible(ctx, p, 'd.lead_id')} AND ${own('d.lead_id')} GROUP BY 1`, p.values];
      case 'cash_collected': {
        // Money in = every increase of a deal's amount_paid in the audit log.
        const lead = `(a.after->>'lead_id')::bigint`;
        const vis = ctx.isAdmin ? 'true' : `${lead} IN (SELECT lead_id FROM lead_owners WHERE user_id = ${p.add(ctx.userId)})`;
        return [`SELECT k, cur, sum(delta) AS v FROM (
                   SELECT ${bucket('a.at')} AS k, a.after->>'currency' AS cur,
                          coalesce((a.after->>'amount_paid')::numeric, 0) - coalesce((a.before->>'amount_paid')::numeric, 0) AS delta
                   FROM audit_log a
                   WHERE a.table_name = 'deals_all' AND a.action IN ('insert', 'update') AND a.at >= ${S} AND a.at < ${E}
                     AND ${vis} AND ${demoRow('deals_all')} AND ${own(lead)}) x
                 WHERE delta > 0 GROUP BY 1, 2`, p.values];
      }
      case 'tasks_completed':
        return [`SELECT ${bucket('t.completed_at')} AS k, count(*)::int AS v FROM todos t
                 WHERE t.done AND t.completed_at >= ${S} AND t.completed_at < ${E} AND ${notDemo(args, 't')}
                   AND ${taskVisible(ctx, p, 't')} AND ${ownerId ? `t.user_id = ${p.add(ownerId)}` : 'true'} GROUP BY 1`, p.values];
      default:
        throw new U.ToolError('INVALID_ARGUMENT', `unknown metric ${metric}`, 'metric');
    }
  }

  const trend_series = {
    name: 'trend_series',
    title: 'Trend series',
    description: 'How one number moves week by week (Monday to Sunday) or month by month, on Africa/Lagos days, oldest first. The last point is the current period so far (partial: true); compare whole periods before drawing conclusions. Metrics: new_pool (Admin or Superadmin only), new_leads, leads_converted, leads_lost, deals_created, deals_won, deals_lost, cash_collected (one series per currency, from increases in deals\' amount paid recorded in the audit log), tasks_completed. owner_id narrows to one person\'s leads, deals and tasks (pool: contacts they added). Demo records are left out unless include_demo is true.',
    inputSchema: {
      type: 'object',
      properties: {
        metric: { type: 'string', enum: METRICS, description: 'What to count' },
        interval: { type: 'string', enum: ['week', 'month'], default: 'week', description: 'week (Monday to Sunday) or month' },
        periods: { type: 'integer', minimum: 1, maximum: 26, default: 8, description: 'How many periods, including the current one: 1 to 26 weeks or 1 to 12 months' },
        owner_id: { type: 'integer', minimum: 1, description: 'Only this person\'s records (others than yourself need an Admin or Superadmin connection)' },
        include_demo: INCLUDE_DEMO,
      },
      required: ['metric'],
      additionalProperties: false,
    },
    async run(ctx, args) {
      const { metric, interval, periods } = args;
      if (periods > MAX_PERIODS[interval]) throw new U.ToolError('INVALID_ARGUMENT', `periods must be at most ${MAX_PERIODS[interval]} for interval ${interval}`, 'periods');
      if (args.owner_id != null && !ctx.isAdmin && args.owner_id !== ctx.userId) throw new U.ToolError('FORBIDDEN', 'another person\'s trend needs an Admin or Superadmin connection', 'owner_id');
      if (metric === 'new_pool' && !ctx.isAdmin) throw new U.ToolError('FORBIDDEN', 'new_pool counts the whole Database Pool and needs an Admin or Superadmin connection', 'metric');
      const owner = args.owner_id != null ? await userPerson(ctx, args.owner_id) : null;
      const today = U.todayLagos();
      const list = periodList(interval, periods, today);
      const s = U.lagosDayStart(list[0].start);
      const e = U.lagosDayStart(U.addDays(list[list.length - 1].end, 1));
      const [sql, values] = metricQuery(ctx, metric, args, interval, s, e, args.owner_id);
      const rows = await ctx.q(sql, values);
      const pointsFrom = (get) => list.map((x, i) => ({ period_start: x.start, period_end: x.end, value: get(x.start), partial: i === list.length - 1 }));
      const data = { metric, interval, periods, owner, from: list[0].start, to: list[list.length - 1].end, today };
      if (metric === 'cash_collected') {
        const byCur = {};
        for (const r of rows) (byCur[r.cur || 'USD'] = byCur[r.cur || 'USD'] || {})[r.k] = Number(r.v);
        data.unit = 'money';
        data.series = Object.keys(byCur).sort().map((cur) => {
          const m = byCur[cur];
          return { currency: cur, total: U.dec(Object.values(m).reduce((a, b) => a + b, 0)), points: pointsFrom((k) => U.dec(m[k] || 0)) };
        });
        data.note = data.series.length
          ? 'Amounts are per currency and are not added across currencies.'
          : 'No payments were recorded in these periods.';
      } else {
        const m = Object.fromEntries(rows.map((r) => [r.k, Number(r.v)]));
        data.unit = 'count';
        data.points = pointsFrom((k) => m[k] || 0);
        data.total = data.points.reduce((a, b) => a + b.value, 0);
      }
      return { data, rows: list.length };
    },
  };

  // ---- funnel_report -------------------------------------------------------------
  const FUNNEL_STEPS = ['pool_added', 'pool_converted', 'leads_created', 'leads_with_deal', 'deals_won'];

  const funnel_report = {
    name: 'funnel_report',
    title: 'Funnel report',
    description: 'How many records moved from the Database Pool to leads to deals to won in a period, and the conversion rate between each step (null when there is nothing to divide by). It counts what happened in the period (activity based), not one group followed over time, so a rate can pass 100%. Steps: pool_added (contacts added to the pool), pool_converted (pool contacts turned into leads), leads_created, leads_with_deal (leads that got a new deal), deals_won (deals that reached Invoice Paid). group_by splits it by lead source, country or owner (owner needs an Admin or Superadmin connection); pool steps fall under the source Database Conversion and under the person who added the contact. A lead with several owners counts once, under the owner with the lowest user id. Pool steps are null for connections that are not Admin or Superadmin. Demo records are left out unless include_demo is true.',
    inputSchema: {
      type: 'object',
      properties: {
        period: { type: 'string', enum: ['last_7_days', 'last_30_days', 'month_to_date', 'quarter_to_date', 'last_90_days'], default: 'last_30_days', description: 'Period (Africa/Lagos days)' },
        group_by: { type: 'string', enum: ['none', 'source', 'country', 'owner'], default: 'none', description: 'Split by lead source, country or owner' },
        include_demo: INCLUDE_DEMO,
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      const g = args.group_by;
      if (g === 'owner' && !ctx.isAdmin) throw new U.ToolError('FORBIDDEN', 'group_by owner needs an Admin or Superadmin connection', 'group_by');
      const today = U.todayLagos();
      const range = args.period === 'last_90_days' ? { from: U.addDays(today, -89), to: today } : U.periodRange(args.period, today);
      const s = U.lagosDayStart(range.from);
      const e = U.lagosDayStart(U.addDays(range.to, 1));
      const keyLead = { none: `'all'`, source: `coalesce(nullif(btrim(l.source), ''), 'Other')`, country: `coalesce(nullif(btrim(l.country), ''), 'Unknown')`,
        owner: `(SELECT min(o.user_id) FROM lead_owners o WHERE o.lead_id = l.id)::text` }[g];
      const keyPool = { none: `'all'`, source: `'Database Conversion'`, country: `coalesce(nullif(btrim(r.country), ''), 'Unknown')`, owner: `r.added_by::text` }[g];

      const counts = {}; // key -> step -> n
      const add = (step, rows) => rows.forEach((r) => {
        const k = r.k == null ? '' : String(r.k);
        counts[k] = counts[k] || {};
        counts[k][step] = (counts[k][step] || 0) + Number(r.n);
      });

      if (ctx.isAdmin) {
        add('pool_added', await ctx.q(`SELECT ${keyPool} AS k, count(*)::int AS n FROM db_records r
          WHERE r.created_at >= $1 AND r.created_at < $2 AND ${notDemo(args, 'r')} GROUP BY 1`, [s, e]));
        add('pool_converted', await ctx.q(`SELECT ${keyPool} AS k, count(DISTINCT a.row_id)::int AS n
          FROM audit_log a JOIN db_records_all r ON r.id::text = a.row_id
          WHERE a.table_name = 'db_records_all' AND a.at >= $1 AND a.at < $2
            AND a.after->>'converted_lead_id' IS NOT NULL AND a.before->>'converted_lead_id' IS NULL
            AND ${notDemo(args, 'r')} GROUP BY 1`, [s, e]));
      }
      {
        const p = new P(); const S = p.add(s), E = p.add(e);
        add('leads_created', await ctx.q(`SELECT ${keyLead} AS k, count(*)::int AS n FROM leads l
          WHERE l.created_at >= ${S} AND l.created_at < ${E} AND ${notDemo(args, 'l')} AND ${leadVisible(ctx, p, 'l.id')} GROUP BY 1`, p.values));
      }
      {
        const p = new P(); const S = p.add(s), E = p.add(e);
        add('leads_with_deal', await ctx.q(`SELECT ${keyLead} AS k, count(DISTINCT l.id)::int AS n FROM deals d JOIN leads l ON l.id = d.lead_id
          WHERE d.created_at >= ${S} AND d.created_at < ${E} AND ${notDemo(args, 'd')} AND ${leadVisible(ctx, p, 'l.id')} GROUP BY 1`, p.values));
      }
      {
        const p = new P(); const S = p.add(s), E = p.add(e);
        add('deals_won', await ctx.q(`SELECT ${keyLead} AS k, count(*)::int AS n FROM deal_events ev JOIN deals d ON d.id = ev.deal_id JOIN leads l ON l.id = d.lead_id
          WHERE ev.created_at >= ${S} AND ev.created_at < ${E} AND ${WON} AND ${notDemo(args, 'd')} AND ${leadVisible(ctx, p, 'l.id')} GROUP BY 1`, p.values));
      }

      const shape = (c) => {
        const out = {};
        FUNNEL_STEPS.forEach((st) => { out[st] = st.startsWith('pool_') && !ctx.isAdmin ? null : (c[st] || 0); });
        return out;
      };
      const rates = (c) => FUNNEL_STEPS.slice(1).map((to, i) => ({ from: FUNNEL_STEPS[i], to, pct: pct(c[to], c[FUNNEL_STEPS[i]]) }));

      const total = {};
      Object.values(counts).forEach((c) => FUNNEL_STEPS.forEach((st) => { total[st] = (total[st] || 0) + (c[st] || 0); }));
      const totals = shape(total);
      const data = {
        period: { from: range.from, to: range.to, label: args.period },
        group_by: g,
        steps: FUNNEL_STEPS,
        totals: { counts: totals, rates: rates(totals) },
        groups: null,
        note: 'Activity based: each step counts what happened in the period, so later steps can include records that started earlier.',
      };
      if (g !== 'none') {
        let names = {};
        if (g === 'owner') {
          const ids = Object.keys(counts).filter((k) => k !== '').map(Number);
          if (ids.length) names = Object.fromEntries((await ctx.q(`SELECT id, full_name, initials FROM users WHERE id = ANY($1::bigint[])`, [ids])).map((u) => [String(u.id), u]));
        }
        data.groups = Object.keys(counts).map((k) => {
          const c = shape(counts[k]);
          let key = k, label = k;
          if (g === 'owner') {
            key = k === '' ? null : Number(k);
            label = k === '' ? 'No owner' : (names[k] ? names[k].full_name : `User ${k}`);
          }
          return { key, label, counts: c, rates: rates(c) };
        }).sort((a, b) => (b.counts.leads_created - a.counts.leads_created) || String(a.label).localeCompare(String(b.label)));
      }
      return { data, rows: data.groups ? data.groups.length : 1 };
    },
  };

  return [whoami, data_quality_report, trend_series, funnel_report];
};
