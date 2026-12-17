// Phase 2 (spec v1.0) insight tools, added to the Phase 1 tool list by
// tools.js. Read-only, like every tool: they run in the same read-only
// transaction with the same visibility, demo, masking and record-access rules.
//   PR 1: whoami, data_quality_report
//   PR 2: trend_series, funnel_report
//   PR 3: receivables_ageing, upcoming_commitments
//   PR 4: briefExtras, the five contract 1.2 blocks of ceo_brief
//   PR 6: pipeline_forecast, targets_vs_actuals (data from migration 0011)
//   PR 7: sales_scorecard
//   PR 8: briefExtras also gives targets, forecast and usd (Phase 2B)

module.exports = function insightTools(h) {
  const { U, P, see, free, notDemo, leadVisible, taskVisible, contactFlags } = h;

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

  async function userPerson(ctx, id, field = 'owner_id') {
    const u = (await ctx.q(`SELECT id, full_name, initials FROM users WHERE id = $1`, [id]))[0];
    if (!u) throw new U.ToolError('NOT_FOUND', `user ${id} was not found`, field);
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

  // ---- receivables_ageing --------------------------------------------------------
  const BUCKETS = [['days_0_30', 0, 30], ['days_31_60', 31, 60], ['days_61_90', 61, 90], ['days_over_90', 91, Infinity]];
  const bucketOf = (days) => BUCKETS.find(([, lo, hi]) => days >= lo && days <= hi)[0];
  // First time the deal reached Invoiced (or Invoice Paid, when it skipped
  // Invoiced), in the exact wording routes/deals.js writes.
  const INVOICED_AT = `(SELECT min(ev.created_at) FROM deal_events ev WHERE ev.deal_id = d.id AND (
      (ev.event_type = 'Stage' AND (ev.detail LIKE '%→ Invoiced%' OR ev.detail LIKE '%→ Invoice Paid%'))
      OR (ev.event_type = 'Created' AND (ev.detail LIKE '%— Invoiced ·%' OR ev.detail LIKE '%— Invoice Paid ·%'))))`;
  const TOP = 20;

  const receivables_ageing = {
    name: 'receivables_ageing',
    title: 'Receivables ageing',
    description: 'Who owes us money, and for how long. Outstanding = value minus amount paid, for deals at Invoiced or Invoice Paid with a balance above 0 (Lost and earlier stages never count). Totals per currency (never added across currencies), split into 0-30, 31-60, 61-90 and over 90 days since the invoice date: the first move to Invoiced in the deal history, else the deal date. Also the 20 largest balances, the largest of each currency first, with client and days. Demo records are left out unless include_demo is true.',
    inputSchema: {
      type: 'object',
      properties: {
        currency: { type: 'string', pattern: '^[A-Z]{3}$', patternMessage: 'must be 3 uppercase letters, for example USD', description: 'Only this currency (ISO 4217, for example NGN)' },
        min_amount: { type: 'number', minimum: 0, description: 'Only balances of at least this amount' },
        include_demo: INCLUDE_DEMO,
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      const today = U.todayLagos();
      const p = new P();
      const w = [`d.stage IN ('Invoiced', 'Invoice Paid')`, `d.value - d.amount_paid > 0`, notDemo(args, 'd'), leadVisible(ctx, p, 'd.lead_id')];
      if (args.currency) w.push(`d.currency = ${p.add(args.currency)}`);
      if (args.min_amount != null) w.push(`d.value - d.amount_paid >= ${p.add(args.min_amount)}`);
      const rows = await ctx.q(
        `SELECT d.id, d.title, d.currency, d.value, d.amount_paid, d.value - d.amount_paid AS balance, d.stage, d.payment_status,
                d.lead_id, l.name AS lead_name, l.email_opt_out, d.is_demo,
                to_char(coalesce(${INVOICED_AT}, d.deal_date) AT TIME ZONE '${TZ}', 'YYYY-MM-DD') AS invoice_date,
                ${INVOICED_AT} IS NULL AS from_deal_date
         FROM deals d LEFT JOIN leads l ON l.id = d.lead_id
         WHERE ${w.join(' AND ')}
         ORDER BY d.currency, balance DESC, d.id`, p.values);
      const byCur = {};
      const items = rows.map((r) => {
        const days = Math.max(0, U.daysBetween(r.invoice_date, today));
        const bucket = bucketOf(days);
        const t = byCur[r.currency] = byCur[r.currency] || { currency: r.currency, outstanding: 0, deals: 0, buckets: Object.fromEntries(BUCKETS.map(([k]) => [k, 0])) };
        t.outstanding += Number(r.balance); t.deals += 1; t.buckets[bucket] += Number(r.balance);
        return { r, days, bucket, rank: t.deals };
      });
      const totals = Object.values(byCur).sort((a, b) => a.currency.localeCompare(b.currency)).map((t) => ({
        currency: t.currency, outstanding: U.dec(t.outstanding), deals: t.deals,
        buckets: Object.fromEntries(Object.entries(t.buckets).map(([k, v]) => [k, U.dec(v)])),
      }));
      const largest = items.slice().sort((a, b) => a.rank - b.rank || a.r.currency.localeCompare(b.r.currency)).slice(0, TOP).map(({ r, days, bucket }) => {
        see(ctx, 'deal', r.id);
        if (r.lead_id) see(ctx, 'lead', r.lead_id);
        return {
          id: Number(r.id), title: free(ctx, r.title),
          client: r.lead_id ? { id: Number(r.lead_id), name: r.lead_name || '', contact_flags: contactFlags(r) } : null,
          stage: r.stage, payment_status: r.payment_status,
          value: U.money(r.value, r.currency), amount_paid: U.money(r.amount_paid, r.currency), outstanding: U.money(r.balance, r.currency),
          invoice_date: r.invoice_date, invoice_date_source: r.from_deal_date ? 'deal_date' : 'deal_history',
          days, bucket, is_demo: !!r.is_demo,
        };
      });
      const data = {
        today,
        filters: { currency: args.currency || null, min_amount: args.min_amount != null ? U.dec(args.min_amount) : null },
        bucket_days: { days_0_30: '0-30', days_31_60: '31-60', days_61_90: '61-90', days_over_90: 'over 90' },
        totals,
        deals_owing: rows.length,
        largest,
        note: rows.length ? 'Amounts are per currency and are not added across currencies.' : 'Nobody owes money on an invoiced deal.',
      };
      return { data, rows: largest.length };
    },
  };

  // ---- upcoming_commitments ------------------------------------------------------
  const MAX_TASKS = 200;
  const MAX_UNDATED = 50;

  const upcoming_commitments = {
    name: 'upcoming_commitments',
    title: 'Upcoming commitments',
    description: 'What is due in the coming days, and for whom: open tasks due from today to today plus days (both included, Africa/Lagos dates), grouped by person and date. Overdue tasks are only counted, separately (use list_tasks with state overdue for the list). Each open lead\'s latest next action has no date in the CRM, so those are listed apart as undated, oldest action first. Admin or Superadmin connections see everyone unless owner_id is given; others see only their own. Demo records are left out unless include_demo is true.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 30, default: 7, description: 'How many days ahead, 1 to 30' },
        owner_id: { type: 'integer', minimum: 1, description: 'Only this person (others than yourself need an Admin or Superadmin connection)' },
        include_demo: INCLUDE_DEMO,
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      if (args.owner_id != null && !ctx.isAdmin && args.owner_id !== ctx.userId) throw new U.ToolError('FORBIDDEN', 'another person\'s commitments need an Admin or Superadmin connection', 'owner_id');
      const owner = args.owner_id != null ? await userPerson(ctx, args.owner_id) : null;
      const who = args.owner_id != null ? args.owner_id : (ctx.isAdmin ? null : ctx.userId);
      const today = U.todayLagos();
      const until = U.addDays(today, args.days);

      const p = new P();
      const T = p.add(today), E = p.add(until);
      const tw = ['NOT t.done', notDemo(args, 't')];
      if (who != null) tw.push(`t.user_id = ${p.add(who)}`);
      const pv = new P();
      p.values.forEach((v) => pv.add(v));
      const leadVis = leadVisible(ctx, pv, 'l.id');
      const tasks = await ctx.q(
        `SELECT t.id, t.title, t.priority, to_char(t.due_date, 'YYYY-MM-DD') AS due, t.user_id, u.full_name, u.initials,
           (SELECT json_build_object('id', l.id, 'name', l.name) FROM leads l WHERE l.id = t.lead_id AND ${leadVis}) AS lead,
           (SELECT json_build_object('id', d.id, 'title', coalesce(nullif(d.title, ''), l.name, '')) FROM deals d LEFT JOIN leads l ON l.id = d.lead_id WHERE d.id = t.deal_id AND ${leadVis}) AS deal
         FROM todos t LEFT JOIN users u ON u.id = t.user_id
         WHERE ${tw.join(' AND ')} AND t.due_date >= ${T}::date AND t.due_date <= ${E}::date
         ORDER BY u.full_name NULLS LAST, t.user_id, t.due_date, CASE t.priority WHEN 'High' THEN 0 WHEN 'Normal' THEN 1 ELSE 2 END, t.id
         LIMIT ${MAX_TASKS + 1}`, pv.values);
      const counts = (await ctx.q(
        `SELECT t.user_id, u.full_name, u.initials,
                count(*) FILTER (WHERE t.due_date < ${T}::date)::int AS overdue,
                count(*) FILTER (WHERE t.due_date >= ${T}::date AND t.due_date <= ${E}::date)::int AS due,
                count(*) FILTER (WHERE t.due_date IS NULL)::int AS no_date
         FROM todos t LEFT JOIN users u ON u.id = t.user_id
         WHERE ${tw.join(' AND ')} GROUP BY 1, 2, 3`, p.values));

      const truncated = tasks.length > MAX_TASKS;
      const people = {};
      const personOf = (id, name, initials) => (people[id] = people[id] || { person: U.person(id, name, initials), due: 0, overdue: 0, no_due_date: 0, dates: [] });
      for (const c of counts) Object.assign(personOf(c.user_id, c.full_name, c.initials), { due: c.due, overdue: c.overdue, no_due_date: c.no_date });
      for (const t of tasks.slice(0, MAX_TASKS)) {
        see(ctx, 'task', t.id);
        if (t.lead) see(ctx, 'lead', t.lead.id);
        if (t.deal) see(ctx, 'deal', t.deal.id);
        const g = personOf(t.user_id, t.full_name, t.initials);
        let d = g.dates[g.dates.length - 1];
        if (!d || d.date !== t.due) g.dates.push(d = { date: t.due, days_from_today: U.daysBetween(today, t.due), tasks: [] });
        d.tasks.push({ id: Number(t.id), title: free(ctx, t.title), priority: t.priority, lead: t.lead || null, deal: t.deal ? { ...t.deal, title: free(ctx, t.deal.title) } : null });
      }
      const list = Object.values(people).filter((g) => g.due || g.overdue)
        .sort((a, b) => b.due - a.due || b.overdue - a.overdue || String(a.person && a.person.full_name).localeCompare(String(b.person && b.person.full_name)));
      const sum = (k) => counts.reduce((s, c) => s + c[k], 0);

      // Undated next actions: each open lead's latest action, when it names one.
      const lp = new P();
      const lw = [`l.status NOT IN ('Converted', 'Lost', 'Disqualified')`, notDemo(args, 'l'), leadVisible(ctx, lp, 'l.id')];
      if (who != null) lw.push(`l.id IN (SELECT lead_id FROM lead_owners WHERE user_id = ${lp.add(who)})`);
      const undated = await ctx.q(
        `SELECT l.id, l.name, l.temp, l.email_opt_out, la.next_action, la.action_date, count(*) OVER () AS n,
           (SELECT coalesce(json_agg(json_build_object('id', u.id, 'full_name', u.full_name, 'initials', u.initials) ORDER BY u.full_name), '[]'::json)
              FROM lead_owners o JOIN users u ON u.id = o.user_id WHERE o.lead_id = l.id) AS owners
         FROM leads l
         JOIN LATERAL (SELECT a.next_action, a.action_date FROM lead_actions a WHERE a.lead_id = l.id ORDER BY a.action_date DESC, a.id DESC LIMIT 1) la ON true
         WHERE ${lw.join(' AND ')} AND coalesce(btrim(la.next_action), '') <> ''
         ORDER BY la.action_date, l.id LIMIT ${MAX_UNDATED}`, lp.values);
      undated.forEach((r) => see(ctx, 'lead', r.id));

      const data = {
        today, until, days: args.days, owner,
        scope: who == null ? 'everyone' : 'one_person',
        totals: { due: sum('due'), overdue: sum('overdue'), no_due_date: sum('no_date'), undated_next_actions: undated.length ? Number(undated[0].n) : 0 },
        people: list,
        truncated,
        undated_next_actions: undated.map((r) => ({
          lead: { id: Number(r.id), name: r.name, temp: r.temp, contact_flags: contactFlags(r) },
          owners: r.owners.map((o) => U.person(o.id, o.full_name, o.initials)),
          next_action: free(ctx, r.next_action),
          last_action_date: U.iso(r.action_date),
          days_since_action: Math.max(0, U.daysBetween(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(r.action_date)), today)),
        })),
        note: truncated ? `Only the first ${MAX_TASKS} tasks are listed; the counts cover all of them.` : null,
      };
      return { data, rows: tasks.length + undated.length };
    },
  };

  // ---- shared by pipeline_forecast and targets_vs_actuals ---------------------------
  // Exchange rates are units of a currency per 1 USD, one per month (0011).
  // A month with no rate uses the latest earlier month's rate and says which;
  // with no rate at all the USD figure is null. Never a rate from elsewhere.
  async function rateBook(ctx) {
    const rows = await ctx.q(`SELECT currency, to_char(month, 'YYYY-MM') AS month, units_per_usd FROM fx_rates ORDER BY currency, month`);
    return (currency, month) => {
      if (currency === 'USD') return { rate: 1, rate_month: null };
      let best = null;
      for (const r of rows) if (r.currency === currency && r.month <= month) best = r;
      return best ? { rate: Number(best.units_per_usd), rate_month: best.month } : null;
    };
  }
  const toUsd = (amount, r) => (r ? U.dec(Number(amount) / r.rate) : null);
  const ym = (ymd) => ymd.slice(0, 7);

  // ---- pipeline_forecast ---------------------------------------------------------
  const pipeline_forecast = {
    name: 'pipeline_forecast',
    title: 'Pipeline forecast',
    description: 'What the open pipeline should bring in, by expected close month (Africa/Lagos), for this month and the next ones. For each month and currency: the open amount (value minus anything already paid), the weighted amount (open amount times the stage win chance the Superadmin set) and USD figures. USD uses that month\'s exchange rate, or the latest earlier one (rate_month says which); with no rate at all usd is null, never a guess. Also: open deals whose expected close date has passed (slipped, up to 20 listed) and open deals with no expected close date (counted). Demo records are left out unless include_demo is true.',
    inputSchema: {
      type: 'object',
      properties: {
        months: { type: 'integer', minimum: 1, maximum: 6, default: 3, description: 'How many months, starting with this one: 1 to 6' },
        include_demo: INCLUDE_DEMO,
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      const today = U.todayLagos();
      const first = today.slice(0, 8) + '01';
      const monthList = Array.from({ length: args.months }, (_, i) => ym(addMonths(first, i)));
      const probs = Object.fromEntries((await ctx.q(`SELECT stage, probability_pct FROM stage_probabilities`)).map((r) => [r.stage, Number(r.probability_pct)]));
      const rate = await rateBook(ctx);
      const p = new P();
      const deals = await ctx.q(
        `SELECT d.id, d.title, d.stage, d.currency, d.value - d.amount_paid AS open_amount, d.is_demo,
                to_char(d.expected_close_date, 'YYYY-MM-DD') AS close, d.lead_id, l.name AS lead_name, l.email_opt_out
         FROM deals d LEFT JOIN leads l ON l.id = d.lead_id
         WHERE d.stage NOT IN ('Lost', 'Invoice Paid') AND ${notDemo(args, 'd')} AND ${leadVisible(ctx, p, 'd.lead_id')}
         ORDER BY d.expected_close_date NULLS LAST, d.id`, p.values);

      const months = Object.fromEntries(monthList.map((m) => [m, {}]));
      const slipped = [], noDate = {}, later = { deals: 0 };
      for (const d of deals) {
        const open = Math.max(0, Number(d.open_amount));
        const pct = probs[d.stage] != null ? probs[d.stage] : 0;
        if (!d.close) {
          const t = noDate[d.currency] = noDate[d.currency] || { currency: d.currency, deals: 0, open: 0 };
          t.deals += 1; t.open += open;
        } else if (d.close < today) {
          slipped.push({ d, open });
        } else if (months[ym(d.close)]) {
          const t = months[ym(d.close)][d.currency] = months[ym(d.close)][d.currency] || { currency: d.currency, deals: 0, open: 0, weighted: 0 };
          t.deals += 1; t.open += open; t.weighted += open * pct / 100;
        } else {
          later.deals += 1;
        }
      }
      const monthOut = monthList.map((m) => {
        const cur = Object.values(months[m]).sort((a, b) => a.currency.localeCompare(b.currency));
        const missing = [];
        let usdOpen = 0, usdWeighted = 0;
        const by_currency = cur.map((t) => {
          const r = rate(t.currency, m);
          if (!r) missing.push(t.currency);
          else { usdOpen += t.open / r.rate; usdWeighted += t.weighted / r.rate; }
          return {
            currency: t.currency, deals: t.deals, open_value: U.dec(t.open), weighted_value: U.dec(t.weighted),
            usd: r ? { open_value: toUsd(t.open, r), weighted_value: toUsd(t.weighted, r), units_per_usd: r.rate, rate_month: r.rate_month } : null,
          };
        });
        return {
          month: m, partial: m === ym(today), by_currency,
          usd_total: missing.length ? null : { open_value: U.dec(usdOpen), weighted_value: U.dec(usdWeighted) },
          note: missing.length ? `No exchange rate for ${missing.join(', ')} yet, so there is no USD total for this month. The Superadmin can add one under Targets & rates.` : null,
        };
      });
      const slippedOut = slipped.slice().sort((a, b) => a.d.close.localeCompare(b.d.close) || a.d.id - b.d.id);
      const listed = slippedOut.slice(0, TOP).map(({ d, open }) => {
        see(ctx, 'deal', d.id);
        if (d.lead_id) see(ctx, 'lead', d.lead_id);
        return {
          id: Number(d.id), title: free(ctx, d.title), stage: d.stage,
          client: d.lead_id ? { id: Number(d.lead_id), name: d.lead_name || '', contact_flags: contactFlags(d) } : null,
          expected_close_date: d.close, days_late: U.daysBetween(d.close, today), open_value: U.money(open, d.currency), is_demo: !!d.is_demo,
        };
      });
      const sumByCur = (list) => {
        const m = {};
        for (const { d, open } of list) { const t = m[d.currency] = m[d.currency] || { currency: d.currency, deals: 0, open: 0 }; t.deals += 1; t.open += open; }
        return Object.values(m).sort((a, b) => a.currency.localeCompare(b.currency)).map((t) => ({ currency: t.currency, deals: t.deals, open_value: U.dec(t.open) }));
      };
      const data = {
        today, months: monthOut,
        slipped: { count: slipped.length, by_currency: sumByCur(slipped), deals: listed },
        no_close_date: {
          count: Object.values(noDate).reduce((s, t) => s + t.deals, 0),
          by_currency: Object.values(noDate).sort((a, b) => a.currency.localeCompare(b.currency)).map((t) => ({ currency: t.currency, deals: t.deals, open_value: U.dec(t.open) })),
        },
        closing_after_window: later.deals,
        stage_probabilities: probs,
        note: 'Open amount = deal value minus anything already paid, for deals not yet Lost or Invoice Paid. Weighted = open amount times the stage win chance.',
      };
      return { data, rows: monthOut.length + listed.length };
    },
  };

  // ---- targets_vs_actuals ----------------------------------------------------------
  const TARGET_METRICS = [
    ['revenue_usd', 'Revenue (USD): money collected in the month'],
    ['new_leads', 'New leads created in the month'],
    ['conversions', 'Leads converted in the month'],
  ];

  const targets_vs_actuals = {
    name: 'targets_vs_actuals',
    title: 'Targets vs actuals',
    needs: 'team',
    description: 'Progress against the monthly targets the Superadmin set (Admin or Superadmin connections): for revenue_usd (money collected in the month, from increases in deals\' amount paid, converted to USD with that month\'s exchange rate or the latest earlier one), new_leads and conversions. For each: target, actual, percent reached, and the pace expected by today (target times the share of the month gone; the whole target for a past month). With no target set it says no_target and gives no percent. A currency with no exchange rate makes revenue usd null and is named, never guessed. Demo records never count.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$', patternMessage: 'must look like 2026-12', description: 'Month as YYYY-MM; default this month (Africa/Lagos)' },
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      if (!ctx.isAdmin) throw new U.ToolError('FORBIDDEN', 'targets_vs_actuals needs an Admin or Superadmin connection');
      const today = U.todayLagos();
      const month = args.month || ym(today);
      const first = month + '-01';
      const next = addMonths(first, 1);
      const last = U.addDays(next, -1);
      const daysIn = U.daysBetween(first, next);
      const share = today < first ? 0 : today > last ? 1 : (U.daysBetween(first, today) + 1) / daysIn;
      const s = U.lagosDayStart(first), e = U.lagosDayStart(next);

      const targets = Object.fromEntries((await ctx.q(`SELECT metric, value FROM monthly_targets WHERE month = $1::date`, [first])).map((r) => [r.metric, Number(r.value)]));
      const cash = await ctx.q(
        `SELECT cur, sum(delta) AS v FROM (
           SELECT a.after->>'currency' AS cur,
                  coalesce((a.after->>'amount_paid')::numeric, 0) - coalesce((a.before->>'amount_paid')::numeric, 0) AS delta
           FROM audit_log a
           WHERE a.table_name = 'deals_all' AND a.action IN ('insert', 'update') AND a.at >= $1 AND a.at < $2
             AND a.row_id NOT IN (SELECT id::text FROM deals_all WHERE is_demo)) x
         WHERE delta > 0 GROUP BY cur ORDER BY cur`, [s, e]);
      const counts = (await ctx.q(
        `SELECT (SELECT count(*)::int FROM leads l WHERE l.created_at >= $1 AND l.created_at < $2 AND NOT l.is_demo) AS new_leads,
                (SELECT count(DISTINCT a.row_id)::int FROM audit_log a
                   WHERE a.table_name = 'leads_all' AND a.at >= $1 AND a.at < $2
                     AND a.row_id NOT IN (SELECT id::text FROM leads_all WHERE is_demo)
                     AND a.after->>'status' = 'Converted'
                     AND (a.action = 'insert' OR a.before->>'status' IS DISTINCT FROM a.after->>'status')) AS conversions`, [s, e]))[0];

      const rate = await rateBook(ctx);
      const missing = [];
      let usd = 0;
      const byCur = cash.map((c) => {
        const r = rate(c.cur, month);
        if (!r) missing.push(c.cur); else usd += Number(c.v) / r.rate;
        return { currency: c.cur, collected: U.dec(c.v), usd: toUsd(c.v, r), units_per_usd: r ? r.rate : null, rate_month: r ? r.rate_month : null };
      });

      const metrics = TARGET_METRICS.map(([key, label]) => {
        const actual = key === 'revenue_usd' ? (missing.length ? null : Math.round(usd * 100) / 100) : counts[key];
        const target = targets[key] != null ? targets[key] : null;
        const out = { metric: key, label, target, actual, status: null, percent_reached: null, expected_by_today: null, on_pace: null };
        if (target == null) out.status = 'no_target';
        else if (actual == null) out.status = 'no_rate';
        else {
          out.percent_reached = target > 0 ? Math.round((actual / target) * 1000) / 10 : null;
          out.expected_by_today = Math.round(target * share * 100) / 100;
          out.on_pace = actual >= out.expected_by_today;
          out.status = actual >= target ? 'reached' : out.on_pace ? 'on_pace' : 'behind';
        }
        if (key === 'revenue_usd') out.by_currency = byCur;
        return out;
      });
      const notes = [];
      if (!Object.keys(targets).length) notes.push(`No targets are set for ${month}. The Superadmin can add them under Targets & rates.`);
      if (missing.length) notes.push(`No exchange rate for ${missing.join(', ')} in or before ${month}, so revenue in USD is not worked out.`);
      const data = {
        month, today, days_in_month: daysIn, share_of_month_gone_pct: Math.round(share * 1000) / 10,
        metrics, note: notes.length ? notes.join(' ') : null,
      };
      return { data, rows: metrics.length };
    },
  };

  // ---- sales_scorecard --------------------------------------------------------------
  const median = (xs) => {
    if (!xs.length) return null;
    const a = xs.slice().sort((x, y) => x - y);
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : Math.round(((a[m - 1] + a[m]) / 2) * 10) / 10;
  };

  const sales_scorecard = {
    name: 'sales_scorecard',
    title: 'Sales scorecard',
    description: 'What each person did in a period (Africa/Lagos days): lead actions by type, leads touched, deals created, deal stage moves, wins (moves to Invoice Paid), money collected per currency, open overdue tasks (today), and the median days from a lead\'s creation to its first action, for leads they created in the period. Credit goes to who did it: the action\'s or event\'s author, the deal\'s creator, and for money the person recorded in the audit log (changes made outside the app, or before the audit log recorded people, have no person and count as unattributed). Admin or Superadmin connections see everyone (or user_id); others see only themselves. team adds everyone up, unattributed included, so the people always add up to the team. Demo records never count.',
    inputSchema: {
      type: 'object',
      properties: {
        period: { type: 'string', enum: ['last_7_days', 'last_30_days', 'month_to_date', 'quarter_to_date', 'last_90_days'], default: 'last_30_days', description: 'Period (Africa/Lagos days)' },
        user_id: { type: 'integer', minimum: 1, description: 'Only this person (others than yourself need an Admin or Superadmin connection)' },
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      if (args.user_id != null && !ctx.isAdmin && args.user_id !== ctx.userId) throw new U.ToolError('FORBIDDEN', 'another person\'s scorecard needs an Admin or Superadmin connection', 'user_id');
      if (args.user_id != null) await userPerson(ctx, args.user_id, 'user_id');
      const only = args.user_id != null ? args.user_id : (ctx.isAdmin ? null : ctx.userId);
      const today = U.todayLagos();
      const range = args.period === 'last_90_days' ? { from: U.addDays(today, -89), to: today } : U.periodRange(args.period, today);
      const s = U.lagosDayStart(range.from), e = U.lagosDayStart(U.addDays(range.to, 1));
      const V = [s, e, today];

      const actions = await ctx.q(
        `SELECT a.done_by AS uid, a.action_type AS k, count(*)::int AS n
         FROM lead_actions a JOIN leads l ON l.id = a.lead_id
         WHERE a.action_date >= $1 AND a.action_date < $2 AND NOT l.is_demo GROUP BY 1, 2`, V.slice(0, 2));
      const touched = await ctx.q(
        `SELECT a.done_by AS uid, count(DISTINCT a.lead_id)::int AS n
         FROM lead_actions a JOIN leads l ON l.id = a.lead_id
         WHERE a.action_date >= $1 AND a.action_date < $2 AND NOT l.is_demo GROUP BY 1`, V.slice(0, 2));
      const created = await ctx.q(
        `SELECT d.created_by AS uid, count(*)::int AS n FROM deals d
         WHERE d.created_at >= $1 AND d.created_at < $2 AND NOT d.is_demo GROUP BY 1`, V.slice(0, 2));
      const events = await ctx.q(
        `SELECT ev.done_by AS uid, count(*) FILTER (WHERE ev.event_type = 'Stage')::int AS moves, count(*) FILTER (WHERE ${WON})::int AS wins
         FROM deal_events ev JOIN deals d ON d.id = ev.deal_id
         WHERE ev.created_at >= $1 AND ev.created_at < $2 AND NOT d.is_demo GROUP BY 1`, V.slice(0, 2));
      const cash = await ctx.q(
        `SELECT uid, cur, sum(delta) AS v FROM (
           SELECT a.actor_user_id AS uid, a.after->>'currency' AS cur,
                  coalesce((a.after->>'amount_paid')::numeric, 0) - coalesce((a.before->>'amount_paid')::numeric, 0) AS delta
           FROM audit_log a
           WHERE a.table_name = 'deals_all' AND a.action IN ('insert', 'update') AND a.at >= $1 AND a.at < $2
             AND a.row_id NOT IN (SELECT id::text FROM deals_all WHERE is_demo)) x
         WHERE delta > 0 GROUP BY 1, 2`, V.slice(0, 2));
      const overdue = await ctx.q(
        `SELECT t.user_id AS uid, count(*)::int AS n FROM todos t
         WHERE NOT t.done AND t.due_date < $1::date AND NOT t.is_demo GROUP BY 1`, [today]);
      const firsts = await ctx.q(
        `SELECT l.created_by AS uid,
                (SELECT min(a.action_date) FROM lead_actions a WHERE a.lead_id = l.id) AS first_at, l.created_at
         FROM leads l WHERE l.created_at >= $1 AND l.created_at < $2 AND NOT l.is_demo`, V.slice(0, 2));

      const people = {};
      const row = (uid) => {
        const k = uid == null ? '' : String(uid);
        return people[k] = people[k] || { uid: uid == null ? null : Number(uid), actions: {}, actions_total: 0, leads_touched: 0, deals_created: 0, stage_moves: 0, wins: 0, collected: {}, overdue_tasks: 0, firsts: [], unanswered: 0 };
      };
      actions.forEach((r) => { const p = row(r.uid); p.actions[r.k] = r.n; p.actions_total += r.n; });
      touched.forEach((r) => { row(r.uid).leads_touched = r.n; });
      created.forEach((r) => { row(r.uid).deals_created = r.n; });
      events.forEach((r) => { const p = row(r.uid); p.stage_moves += r.moves; p.wins += r.wins; });
      cash.forEach((r) => { const p = row(r.uid); p.collected[r.cur] = (p.collected[r.cur] || 0) + Number(r.v); });
      overdue.forEach((r) => { row(r.uid).overdue_tasks = r.n; });
      firsts.forEach((r) => {
        const p = row(r.uid);
        if (r.first_at) p.firsts.push(Math.max(0, Math.round((Date.parse(r.first_at) - Date.parse(r.created_at)) / 864e5 * 10) / 10));
        else p.unanswered += 1;
      });

      const ids = Object.values(people).map((p) => p.uid).filter((x) => x != null);
      const users = ids.length ? Object.fromEntries((await ctx.q(`SELECT id, full_name, initials, is_active FROM users WHERE id = ANY($1::bigint[])`, [ids])).map((u) => [Number(u.id), u])) : {};
      const shape = (p) => ({
        actions_by_type: Object.fromEntries(Object.keys(p.actions).sort().map((k) => [k, p.actions[k]])),
        actions_total: p.actions_total,
        leads_touched: p.leads_touched,
        deals_created: p.deals_created,
        stage_moves: p.stage_moves,
        wins: p.wins,
        collected: Object.keys(p.collected).sort().map((c) => ({ currency: c, amount: U.dec(p.collected[c]) })),
        overdue_tasks: p.overdue_tasks,
        new_leads_created: p.firsts.length + p.unanswered,
        new_leads_without_action: p.unanswered,
        median_days_to_first_action: median(p.firsts),
      });
      const all = Object.values(people);
      const team = { uid: null, actions: {}, actions_total: 0, leads_touched: 0, deals_created: 0, stage_moves: 0, wins: 0, collected: {}, overdue_tasks: 0, firsts: [], unanswered: 0 };
      for (const p of all) {
        for (const [k, n] of Object.entries(p.actions)) team.actions[k] = (team.actions[k] || 0) + n;
        for (const f of ['actions_total', 'leads_touched', 'deals_created', 'stage_moves', 'wins', 'overdue_tasks', 'unanswered']) team[f] += p[f];
        for (const [c, v] of Object.entries(p.collected)) team.collected[c] = (team.collected[c] || 0) + v;
        team.firsts.push(...p.firsts);
      }
      let list = all.filter((p) => p.uid != null).map((p) => {
        const u = users[p.uid] || {};
        return { person: U.person(p.uid, u.full_name, u.initials), active: u.is_active == null ? null : !!u.is_active, ...shape(p) };
      });
      if (only != null) {
        list = list.filter((x) => x.person.id === only);
        if (!list.length) {
          const u = await userPerson(ctx, only, 'user_id');
          list = [{ person: u, active: null, ...shape(row(only)) }];
        }
      }
      list.sort((a, b) => b.wins - a.wins || b.actions_total - a.actions_total || a.person.full_name.localeCompare(b.person.full_name));
      const un = people[''];
      const data = {
        period: { from: range.from, to: range.to, label: args.period },
        today,
        people: list,
        unattributed: only == null ? (un ? shape(un) : null) : undefined,
        team: only == null ? shape(team) : undefined,
        note: 'leads_touched counts a lead once per person, so the team figure can be more than the number of different leads.',
      };
      if (only != null) { delete data.unattributed; delete data.team; }
      return { data, rows: list.length };
    },
  };

  // ---- ceo_brief blocks (contract 1.2) --------------------------------------------
  const fmtMoney = (amount, currency) => `${currency} ${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const fmtDay = (ymd) => `${Number(ymd.slice(8, 10))} ${MONTHS[Number(ymd.slice(5, 7)) - 1]}`;
  const COMPARED = [
    ['new leads', (b) => b.leads.new],
    ['deal wins', (b) => b.deals.won],
    ['new deals', (b) => b.deals.new],
    ['contacts added to the Database Pool', (b) => b.pool.added_in_period],
    ['tasks completed', (b) => b.tasks.done_in_period],
  ];
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  // brief = the 1.1 answer (period, pipeline, ..., attention, previous).
  async function briefExtras(ctx, brief, today) {
    const quiet = { ...ctx, seen: null }; // blocks that return no record ids
    const week = (metric) => trend_series.run(quiet, { metric, interval: 'week', periods: 8, include_demo: false });
    const trendData = {
      new_leads: (await week('new_leads')).data,
      deals_won: (await week('deals_won')).data,
      cash_collected: (await week('cash_collected')).data,
    };
    const pts = (d) => d.points.map((p) => ({ period_start: p.period_start, value: p.value, partial: p.partial }));
    const trend = {
      interval: 'week', weeks: 8, from: trendData.new_leads.from, to: trendData.new_leads.to,
      new_leads: pts(trendData.new_leads),
      deals_won: pts(trendData.deals_won),
      cash_collected: trendData.cash_collected.series.map((x) => ({ currency: x.currency, total: x.total, points: x.points.map((p) => ({ period_start: p.period_start, value: p.value, partial: p.partial })) })),
    };

    const rec = (await receivables_ageing.run(quiet, { include_demo: false })).data;
    const receivables = {
      deals_owing: rec.deals_owing,
      by_currency: rec.totals.map((t) => ({ currency: t.currency, outstanding: t.outstanding, over_90_days: t.buckets.days_over_90 })),
    };

    const up = (await upcoming_commitments.run(quiet, { days: 7, include_demo: false })).data;
    const dueTasks = [];
    for (const g of up.people) for (const d of g.dates) for (const t of d.tasks) dueTasks.push({ id: t.id, title: t.title, due_date: d.date, assignee: g.person, priority: t.priority });
    dueTasks.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id);
    const upcoming = { days: 7, until: up.until, due: up.totals.due, overdue: up.totals.overdue, tasks: dueTasks.slice(0, 10) };
    upcoming.tasks.forEach((t) => see(ctx, 'task', t.id));

    let data_quality = null;
    if (ctx.isAdmin) {
      const dq = (await data_quality_report.run(quiet, { scope: 'all' })).data;
      data_quality = { trust: dq.trust, trust_note: dq.trust_note, top_problems: dq.top_problems };
    }

    // Headlines: fixed rules in a fixed order, so the same data always gives
    // the same sentences. At most 5.
    const headlines = [];
    const add = (kind, text, ids = []) => headlines.push({ kind, text, ids });
    const days = U.daysBetween(brief.period.from, brief.period.to) + 1;
    if (data_quality && data_quality.trust !== 'good') {
      add('data_quality', `Data quality is ${data_quality.trust}, so treat the figures with care. ${data_quality.trust_note.replace(/^\w+: /, '')}`);
    }
    const activity = brief.leads.new + brief.deals.new + brief.deals.won + brief.deals.lost + brief.tasks.done_in_period + brief.pool.added_in_period;
    if (activity === 0) add('quiet_period', `Quiet period: no new leads, deals, wins, losses, completed tasks or new pool contacts in these ${days} days.`);
    if (brief.previous) {
      let best = null;
      for (const [label, get] of COMPARED) {
        const now = get(brief), before = get(brief.previous);
        if (now !== before && (!best || Math.abs(now - before) > Math.abs(best.now - best.before))) best = { label, now, before };
      }
      if (best) add('biggest_change', `${best.label[0].toUpperCase() + best.label.slice(1)} ${best.now > best.before ? 'rose' : 'fell'} from ${best.before} to ${best.now} compared with the previous ${days} days.`);
    }
    if (rec.largest.length) {
      const top = rec.largest.slice().sort((a, b) => b.days - a.days || Number(b.outstanding.amount) - Number(a.outstanding.amount))[0];
      add('oldest_receivable', `${fmtMoney(top.outstanding.amount, top.outstanding.currency)} is still owed on ${top.title || 'deal ' + top.id}${top.client ? ` (${top.client.name})` : ''}, ${plural(top.days, 'day', 'days')} after invoicing.`,
        [{ entity: 'deal', id: top.id }]);
      see(ctx, 'deal', top.id);
    }
    const quietHot = brief.attention.filter((a) => a.kind === 'idle_hot_lead')[0];
    if (quietHot) add('hot_lead_quiet', `Hot lead ${quietHot.title} has had no action for ${quietHot.days} days.`, [{ entity: 'lead', id: quietHot.id }]);
    const lastWeek = trend.new_leads[trend.new_leads.length - 2];
    if (lastWeek && lastWeek.value === 0) add('no_new_leads', `No new leads were added last week (${fmtDay(lastWeek.period_start)} to ${fmtDay(U.addDays(lastWeek.period_start, 6))}).`);
    if (up.totals.overdue > 0) {
      const ids = brief.attention.filter((a) => a.kind === 'overdue_task').map((a) => ({ entity: 'task', id: a.id }));
      add('overdue_tasks', `${plural(up.totals.overdue, 'task is', 'tasks are')} overdue${ids.length ? `; the oldest is ${brief.attention.find((a) => a.kind === 'overdue_task').days} days late` : ''}.`, ids);
    }
    if (!headlines.length) add('quiet_period', 'Quiet period: nothing needs attention.');

    // Phase 2B (PR 8): targets, forecast and USD equivalents. They use the
    // same tools and the same exchange-rate rule, so the brief never disagrees
    // with pipeline_forecast or targets_vs_actuals.
    let targets = null;
    if (ctx.isAdmin) {
      const t = (await targets_vs_actuals.run(quiet, {})).data;
      targets = {
        month: t.month, share_of_month_gone_pct: t.share_of_month_gone_pct,
        metrics: t.metrics.map((m) => ({ metric: m.metric, target: m.target, actual: m.actual, percent_reached: m.percent_reached, expected_by_today: m.expected_by_today, status: m.status })),
        note: t.note,
      };
    }

    const fc = (await pipeline_forecast.run(quiet, { months: 3, include_demo: false })).data;
    const forecast = {
      months: fc.months.map((m) => ({
        month: m.month, partial: m.partial,
        weighted_usd: m.usd_total ? m.usd_total.weighted_value : null,
        open_usd: m.usd_total ? m.usd_total.open_value : null,
        missing_rates: m.by_currency.filter((c) => !c.usd).map((c) => c.currency),
      })),
      slipped_deals: fc.slipped.count,
      no_close_date_deals: fc.no_close_date.count,
      note: 'Weighted = open amount (value minus paid) times the stage win chance, by expected close month, in USD. A month with a currency that has no exchange rate has null USD figures and names the currency in missing_rates.',
    };

    const rate = await rateBook(ctx);
    const month = ym(brief.period.to);
    const missing = new Set();
    const usdOf = (amount, currency) => {
      const r = rate(currency, month);
      if (!r) { missing.add(currency); return { usd: null, rate_month: null }; }
      return { usd: toUsd(amount, r), rate_month: r.rate_month };
    };
    const sum = (rows, key) => (rows.some((x) => x[key] == null) ? null : U.dec(rows.reduce((a, x) => a + Number(x[key]), 0)));
    const pipeUsd = (brief.pipeline || []).map((x) => { const u = usdOf(x.value, x.currency); return { stage: x.stage, currency: x.currency, value: x.value, value_usd: u.usd, rate_month: u.rate_month }; });
    const cashUsd = (brief.cash || []).map((x) => {
      const u = usdOf(x.invoiced, x.currency);
      const r = rate(x.currency, month);
      return { currency: x.currency, invoiced_usd: u.usd, paid_usd: toUsd(x.paid, r), outstanding_usd: toUsd(x.outstanding, r), rate_month: u.rate_month };
    });
    const recUsd = receivables.by_currency.map((x) => {
      const u = usdOf(x.outstanding, x.currency);
      return { currency: x.currency, outstanding_usd: u.usd, over_90_days_usd: toUsd(x.over_90_days, rate(x.currency, month)), rate_month: u.rate_month };
    });
    const usd = {
      month,
      pipeline: brief.pipeline ? pipeUsd : null,
      cash: brief.cash ? cashUsd : null,
      receivables: recUsd,
      totals: {
        pipeline: brief.pipeline ? sum(pipeUsd, 'value_usd') : null,
        cash_invoiced: brief.cash ? sum(cashUsd, 'invoiced_usd') : null,
        cash_paid: brief.cash ? sum(cashUsd, 'paid_usd') : null,
        receivables_outstanding: sum(recUsd, 'outstanding_usd'),
      },
      missing_rates: [...missing].sort(),
      note: missing.size
        ? `No exchange rate for ${[...missing].sort().join(', ')} in or before ${month}, so those USD figures and any total that needs them are null. The Superadmin can add rates under Targets & rates.`
        : null,
    };

    return { headlines: headlines.slice(0, 5), trend, receivables, upcoming, data_quality, targets, forecast, usd };
  }

  const list = [whoami, data_quality_report, trend_series, funnel_report, receivables_ageing, upcoming_commitments, pipeline_forecast, targets_vs_actuals, sales_scorecard];
  list.briefExtras = briefExtras;
  return list;
};
