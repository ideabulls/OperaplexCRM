// The 14 Phase 1 read-only tools of "OperaplexCRM MCP tool specification v1.0",
// with the v1.1 additions of Phase 1.1 section E (is_demo, include_demo).
//
// Each tool has: name, description, inputSchema (published in tools/list and
// enforced by schema.js), needs (extra scope), and run(ctx, args) which
// returns { data, meta?, rows } where rows is the row count for the log.
//
// ctx = { q(sql, params) -> rows, userId, isAdmin, contacts, team }
// Every query reads the leads, db_records, deals and todos VIEWS, so hidden
// (soft-deleted) rows never appear.

const U = require('./util');
const pii = require('./pii');
const { ToolError } = U;

// ---- allowed values (spec: Common conventions) -----------------------------
const LEAD_STATUS = ['Contacted', 'Qualified', 'Disqualified', 'Progressing', 'Quoted', 'Converted', 'Lost'];
const LEAD_TEMP = ['Cold', 'Warm', 'Hot'];
const LEAD_SOURCE = ['Cold Call', 'Cold Email', 'Database Conversion', 'Referral', 'Website', 'Event', 'Other'];
const DEAL_STAGE = ['Quoted', 'Negotiated', 'Invoiced', 'Invoice Paid', 'Lost'];
const PAYMENT_STATUS = ['Unpaid', 'Partially Paid', 'Fully Paid'];
const PRIORITY = ['Low', 'Normal', 'High'];
const CLOSED_LEAD = ['Converted', 'Lost', 'Disqualified'];
const CLOSED_DEAL = ['Lost', 'Invoice Paid'];

// ---- schema snippets --------------------------------------------------------
const id = (description) => ({ type: 'integer', minimum: 1, description });
const date = (description) => ({ type: 'string', format: 'date', description });
const enumArr = (values, description, maxItems) => ({
  type: 'array', items: { type: 'string', enum: values }, minItems: 1, maxItems: maxItems || values.length, uniqueItems: true, description,
});
const text = (min, max, description) => ({ type: 'string', minLength: min, maxLength: max, description });
const LIMIT = { type: 'integer', minimum: 1, maximum: 100, default: 25, description: 'Rows per page, 1 to 100' };
const CURSOR = { type: 'string', description: 'next_cursor from the previous call with the same filters (valid 15 minutes)' };
const INCLUDE_DEMO = { type: 'boolean', default: false, description: 'Also include records tagged Demo (sample data from the old CRM); default false' };
const COUNTRY = text(1, 60, 'Exact country name, case-insensitive, for example Nigeria');
const CURRENCY = { type: 'string', pattern: '^[A-Z]{3}$', patternMessage: 'must be 3 uppercase letters, for example USD', description: 'ISO 4217 code, for example USD' };

// ---- SQL parameter builder ---------------------------------------------------
class P {
  constructor() { this.values = []; }
  add(v) { this.values.push(v); return '$' + this.values.length; }
}

// Row visibility (spec: Permission model).
function leadVisible(ctx, p, col) {
  if (ctx.isAdmin) return 'true';
  return `${col} IN (SELECT lead_id FROM lead_owners WHERE user_id = ${p.add(ctx.userId)})`;
}
function taskVisible(ctx, p, alias) {
  if (ctx.isAdmin) return 'true';
  return `${alias}.user_id = ${p.add(ctx.userId)}`;
}

// Demo records (spec v1.1, section E): left out unless include_demo is true.
function notDemo(args, alias) {
  return args && args.include_demo ? 'true' : `NOT ${alias}.is_demo`;
}

const OWNERS_JSON = (leadCol) => `(SELECT coalesce(json_agg(json_build_object('id', u.id, 'full_name', u.full_name, 'initials', u.initials) ORDER BY u.full_name), '[]'::json)
   FROM lead_owners lo JOIN users u ON u.id = lo.user_id WHERE lo.lead_id = ${leadCol})`;

const STAGE_SINCE = (dealAlias) => `coalesce((SELECT max(e.created_at) FROM deal_events e WHERE e.deal_id = ${dealAlias}.id AND e.event_type = 'Stage'), ${dealAlias}.created_at)`;

function owners(v) {
  return (v || []).map((o) => U.person(o.id, o.full_name, o.initials));
}

function contactFields(ctx, r) {
  return {
    email: ctx.contacts ? (r.email || '') : U.maskEmail(r.email),
    phone: ctx.contacts ? (r.phone || '') : U.maskPhone(r.phone),
  };
}

// D1: free text (notes, descriptions, titles...) passes through the PII
// detector unless the connection may see contact details. Masked BEFORE it is
// shortened, so a number is never cut in half. Counts go to meta.masked_matches.
function free(ctx, v) {
  const s = v == null ? '' : String(v);
  if (ctx.contacts || !s) return s;
  const r = pii.maskText(s);
  ctx.maskedMatches = (ctx.maskedMatches || 0) + r.matches;
  return r.text;
}

// C2: note a record whose fields the answer shows. mcp.js writes these to
// ai_record_access after a successful call (ids only).
function see(ctx, entity, id) {
  if (ctx.seen && id != null) ctx.seen.push([entity, Number(id)]);
}

// D4: flags on pool contacts and leads (contract v1.1).
function contactFlags(r) {
  return r.email_opt_out ? ['email_opted_out'] : [];
}
const OPTED_OUT_NOTE = ' · opted out of email';

function social(r) {
  return { linkedin_url: r.linkedin_url || '', x_url: r.x_url || '', facebook_url: r.facebook_url || '' };
}

function page(tool, args, items, total, offset) {
  const next = offset + items.length < total ? U.makeCursor(tool, args, offset + items.length) : null;
  return { data: { items }, meta: { next_cursor: next, total, truncated: false }, rows: items.length };
}

function daysSince(ts, today = U.todayLagos()) {
  if (!ts) return null;
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: U.BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
  return Math.max(0, U.daysBetween(d, today));
}

// =============================================================================
// Tool 1: ceo_brief
// =============================================================================
async function briefFor(ctx, range, today, withSnapshot) {
  const start = U.lagosDayStart(range.from);
  const end = U.lagosDayStart(U.addDays(range.to, 1));
  const out = {};

  if (withSnapshot) {
    const p = new P();
    const pipe = await ctx.q(
      `SELECT d.stage, d.currency, count(*)::int AS n, sum(d.value) AS v FROM deals d
       WHERE d.stage NOT IN ('Lost', 'Invoice Paid') AND NOT d.is_demo AND ${leadVisible(ctx, p, 'd.lead_id')}
       GROUP BY d.stage, d.currency`, p.values);
    pipe.sort((a, b) => DEAL_STAGE.indexOf(a.stage) - DEAL_STAGE.indexOf(b.stage) || a.currency.localeCompare(b.currency));
    out.pipeline = pipe.map((r) => ({ stage: r.stage, currency: r.currency, count: r.n, value: U.dec(r.v) }));

    const p2 = new P();
    const cash = await ctx.q(
      `SELECT d.currency, sum(d.value) AS inv, sum(d.amount_paid) AS paid FROM deals d
       WHERE d.stage IN ('Invoiced', 'Invoice Paid') AND NOT d.is_demo AND ${leadVisible(ctx, p2, 'd.lead_id')}
       GROUP BY d.currency ORDER BY d.currency`, p2.values);
    out.cash = cash.map((r) => ({ currency: r.currency, invoiced: U.dec(r.inv), paid: U.dec(r.paid), outstanding: U.dec(Math.max(0, r.inv - r.paid)) }));
  } else {
    out.pipeline = null;
    out.cash = null;
  }

  // Leads
  {
    const p = new P();
    const s = p.add(start), e = p.add(end);
    const vis = leadVisible(ctx, p, 'l.id');
    const rows = await ctx.q(`SELECT l.temp, l.status FROM leads l WHERE l.created_at >= ${s} AND l.created_at < ${e} AND NOT l.is_demo AND ${vis}`, p.values);
    const byTemp = {}, byStatus = {};
    for (const r of rows) {
      byTemp[r.temp] = (byTemp[r.temp] || 0) + 1;
      byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    }
    const p2 = new P();
    const s2 = p2.add(start), e2 = p2.add(end);
    const vis2 = ctx.isAdmin ? 'true' : `a.row_id::bigint IN (SELECT lead_id FROM lead_owners WHERE user_id = ${p2.add(ctx.userId)})`;
    const moves = await ctx.q(
      `SELECT a.after->>'status' AS st, count(DISTINCT a.row_id)::int AS n FROM audit_log a
       WHERE a.table_name = 'leads_all' AND a.at >= ${s2} AND a.at < ${e2} AND ${vis2}
         AND a.row_id NOT IN (SELECT id::text FROM leads_all WHERE is_demo)
         AND a.after->>'status' IN ('Converted', 'Lost')
         AND (a.action = 'insert' OR a.before->>'status' IS DISTINCT FROM a.after->>'status')
       GROUP BY 1`, p2.values);
    const m = Object.fromEntries(moves.map((r) => [r.st, r.n]));
    out.leads = { new: rows.length, by_temp: byTemp, by_status: byStatus, converted: m.Converted || 0, lost: m.Lost || 0 };
  }

  // Deals
  {
    const p = new P();
    const s = p.add(start), e = p.add(end);
    const vis = leadVisible(ctx, p, 'd.lead_id');
    const r = (await ctx.q(
      `SELECT
         (SELECT count(*)::int FROM deals d WHERE d.created_at >= ${s} AND d.created_at < ${e} AND NOT d.is_demo AND ${vis}) AS new,
         count(*) FILTER (WHERE (ev.event_type = 'Stage' AND ev.detail LIKE '%→ Invoice Paid%') OR (ev.event_type = 'Created' AND ev.detail LIKE '%— Invoice Paid ·%'))::int AS won,
         count(*) FILTER (WHERE (ev.event_type = 'Stage' AND ev.detail LIKE '%→ Lost%') OR (ev.event_type = 'Created' AND ev.detail LIKE '%— Lost ·%'))::int AS lost,
         count(*) FILTER (WHERE ev.event_type = 'Stage')::int AS moves
       FROM deal_events ev JOIN deals d ON d.id = ev.deal_id
       WHERE ev.created_at >= ${s} AND ev.created_at < ${e} AND NOT d.is_demo AND ${vis}`, p.values))[0];
    out.deals = { new: r.new, won: r.won, lost: r.lost, stage_moves: r.moves };
  }

  // Tasks
  {
    const p = new P();
    const s = p.add(start), e = p.add(end), t = p.add(today);
    const vis = taskVisible(ctx, p, 't');
    const r = (await ctx.q(
      `SELECT count(*) FILTER (WHERE NOT t.done)::int AS open,
              count(*) FILTER (WHERE NOT t.done AND t.due_date < ${t}::date)::int AS overdue,
              count(*) FILTER (WHERE t.done AND t.completed_at >= ${s} AND t.completed_at < ${e})::int AS done
       FROM todos t WHERE NOT t.is_demo AND ${vis}`, p.values))[0];
    out.tasks = withSnapshot ? { open: r.open, overdue: r.overdue, done_in_period: r.done } : { open: null, overdue: null, done_in_period: r.done };
  }

  // Pool (visible to everyone)
  {
    const p = new P();
    const s = p.add(start), e = p.add(end);
    const r = (await ctx.q(
      `SELECT (SELECT count(*)::int FROM db_records WHERE NOT is_demo) AS total,
              (SELECT count(*)::int FROM db_records WHERE created_at >= ${s} AND created_at < ${e} AND NOT is_demo) AS added,
              (SELECT count(DISTINCT row_id)::int FROM audit_log WHERE table_name = 'db_records_all' AND at >= ${s} AND at < ${e}
                 AND after->>'converted_lead_id' IS NOT NULL AND before->>'converted_lead_id' IS NULL
                 AND row_id NOT IN (SELECT id::text FROM db_records_all WHERE is_demo)) AS converted,
              (SELECT count(*)::int FROM db_records WHERE email_opt_out AND NOT is_demo) AS opted_out`, p.values))[0];
    out.pool = withSnapshot
      ? { total: r.total, added_in_period: r.added, converted_in_period: r.converted, opted_out: r.opted_out }
      : { total: null, added_in_period: r.added, converted_in_period: r.converted, opted_out: null };
  }
  return out;
}

async function attentionItems(ctx, today) {
  const items = [];
  {
    const p = new P();
    const t = p.add(today);
    const rows = await ctx.q(
      `SELECT t.id, t.title, (${t}::date - t.due_date) AS days FROM todos t
       WHERE NOT t.done AND t.due_date < ${t}::date AND NOT t.is_demo AND ${taskVisible(ctx, p, 't')}
       ORDER BY days DESC LIMIT 10`, p.values);
    rows.forEach((r) => items.push({ kind: 'overdue_task', id: r.id, title: free(ctx, r.title), days: Number(r.days) }));
  }
  {
    const p = new P();
    const rows = await ctx.q(
      `SELECT d.id, coalesce(nullif(d.title, ''), l.name, '') AS title, ${STAGE_SINCE('d')} AS since
       FROM deals d LEFT JOIN leads l ON l.id = d.lead_id
       WHERE d.stage NOT IN ('Lost', 'Invoice Paid') AND NOT d.is_demo AND ${leadVisible(ctx, p, 'd.lead_id')}`, p.values);
    rows.forEach((r) => {
      const days = daysSince(r.since, today);
      if (days >= 14) items.push({ kind: 'stalled_deal', id: r.id, title: free(ctx, r.title), days });
    });
  }
  {
    const p = new P();
    const rows = await ctx.q(
      `SELECT l.id, l.name, coalesce((SELECT max(a.action_date) FROM lead_actions a WHERE a.lead_id = l.id), l.created_at) AS last
       FROM leads l WHERE l.temp = 'Hot' AND l.status NOT IN ('Converted', 'Lost', 'Disqualified') AND NOT l.is_demo AND ${leadVisible(ctx, p, 'l.id')}`, p.values);
    rows.forEach((r) => {
      const days = daysSince(r.last, today);
      if (days >= 7) items.push({ kind: 'idle_hot_lead', id: r.id, title: r.name, days });
    });
  }
  items.sort((a, b) => b.days - a.days);
  const top = items.slice(0, 10);
  top.forEach((i) => see(ctx, { overdue_task: 'task', stalled_deal: 'deal', idle_hot_lead: 'lead' }[i.kind], i.id));
  return top;
}

// Contract 1.2 additions to the brief: five blocks after the 1.1 fields,
// which stay exactly as they were (see ceo-brief-regression.test.js).
const BRIEF_V12_NOTE = ' It is the first call for a weekly review. Contract 1.2 adds: headlines (up to 5 plain sentences worked out by the server, each with the record ids it is about; repeat them rather than invent your own), trend (the last 8 weeks of new leads, deal wins and cash collected per currency), receivables (money owed per currency and the part over 90 days), upcoming (tasks due in the next 7 days and the overdue count) and data_quality (Admin or Superadmin connections: trust level and top 3 problems; when trust is not good, say so before giving any figures). It also gives targets (Admin or Superadmin connections: this month\'s targets against actuals and pace), forecast (the open pipeline for this month and the next 2, weighted by stage win chance, in USD) and usd (a USD equivalent for each pipeline, cash and receivables currency total, using the period end month\'s exchange rate or the latest earlier one; null with a note when a rate is missing, never a guess).';
const BRIEF_V12_KEYS = ['headlines', 'trend', 'receivables', 'upcoming', 'data_quality', 'targets', 'forecast', 'usd'];

const ceo_brief = {
  name: 'ceo_brief',
  title: 'CEO brief',
  description: 'One-call business snapshot for a period (demo records never counted): open pipeline by stage and currency, cash invoiced vs paid, new/converted/lost leads, deal wins and stage moves, open and overdue tasks, Database Pool growth, plus up to 10 items needing attention. Use this first for any "how is the business doing" question.' + BRIEF_V12_NOTE,
  inputSchema: {
    type: 'object',
    properties: {
      period: { type: 'string', enum: ['last_7_days', 'last_30_days', 'month_to_date', 'quarter_to_date'], default: 'last_7_days', description: 'Period to report on (Africa/Lagos days)' },
      compare: { type: 'boolean', default: true, description: 'Also return the previous equal period' },
    },
    additionalProperties: false,
  },
  async run(ctx, args) {
    const today = U.todayLagos();
    const range = U.periodRange(args.period, today);
    const cur = await briefFor(ctx, range, today, true);
    const data = { period: { from: range.from, to: range.to, label: args.period }, ...cur, attention: await attentionItems(ctx, today) };
    if (args.compare) {
      const len = U.daysBetween(range.from, range.to) + 1;
      const prev = { from: U.addDays(range.from, -len), to: U.addDays(range.from, -1) };
      data.previous = { period: prev, ...(await briefFor(ctx, prev, today, false)) };
    }
    Object.assign(data, await INSIGHT.briefExtras(ctx, data, today));
    return { data, rows: 1 };
  },
};

// =============================================================================
// Tool 2: search
// =============================================================================
const search = {
  name: 'search',
  title: 'Search CRM',
  description: 'Find Database Pool contacts, leads and deals by a word or phrase (name, company contact, industry, tag, product, deal title; email only when contact details are allowed). Returns ids to use with get_pool_contact, get_lead or get_deal.',
  inputSchema: {
    type: 'object',
    properties: {
      query: text(2, 100, 'Words to look for'),
      types: { ...enumArr(['pool', 'lead', 'deal'], 'Which record types to search; default all three') },
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20, description: 'Maximum results per type' },
      include_demo: INCLUDE_DEMO,
    },
    required: ['query'],
    additionalProperties: false,
  },
  async run(ctx, args) {
    const types = args.types || ['pool', 'lead', 'deal'];
    const results = [];
    const like = '%' + args.query.replace(/[\\%_]/g, (c) => '\\' + c) + '%';

    if (types.includes('lead')) {
      const p = new P();
      const L = p.add(like);
      const email = ctx.contacts ? `WHEN l.email ILIKE ${L} THEN 'email'` : '';
      const rows = await ctx.q(
        `SELECT * FROM (
           SELECT l.id, l.name, l.temp, l.status, l.updated_at, l.is_demo, l.email_opt_out, ${OWNERS_JSON('l.id')} AS owners,
             CASE WHEN l.name ILIKE ${L} THEN 'name' WHEN l.contact_person ILIKE ${L} THEN 'contact_person'
                  WHEN l.product ILIKE ${L} THEN 'product' WHEN array_to_string(l.tags, ' ') ILIKE ${L} THEN 'tags' ${email} END AS matched
           FROM leads l WHERE ${notDemo(args, 'l')} AND ${leadVisible(ctx, p, 'l.id')}) x
         WHERE matched IS NOT NULL ORDER BY updated_at DESC, id DESC LIMIT ${p.add(args.limit)}`, p.values);
      rows.forEach((r) => {
        const o = (r.owners || []).map((x) => x.full_name).join(', ');
        results.push({
          type: 'lead', id: r.id, title: r.name, subtitle: free(ctx, `${r.temp} · ${r.status}${o ? ' · owner ' + o : ''}`) + (r.email_opt_out ? OPTED_OUT_NOTE : ''),
          matched_on: r.matched, updated_at: U.iso(r.updated_at), is_demo: !!r.is_demo, contact_flags: contactFlags(r),
        });
      });
    }
    if (types.includes('deal')) {
      const p = new P();
      const L = p.add(like);
      const rows = await ctx.q(
        `SELECT * FROM (
           SELECT d.id, d.title, d.stage, d.value, d.currency, d.updated_at, d.is_demo, l.name AS lead_name,
             CASE WHEN d.title ILIKE ${L} THEN 'title' WHEN d.product ILIKE ${L} THEN 'product' END AS matched
           FROM deals d LEFT JOIN leads l ON l.id = d.lead_id WHERE ${notDemo(args, 'd')} AND ${leadVisible(ctx, p, 'd.lead_id')}) x
         WHERE matched IS NOT NULL ORDER BY updated_at DESC, id DESC LIMIT ${p.add(args.limit)}`, p.values);
      rows.forEach((r) => results.push({
        type: 'deal', id: r.id, title: free(ctx, r.title || r.lead_name || ''),
        // built from masked parts, so the money value is never taken for a phone number
        subtitle: `${r.stage} · ${U.dec(r.value)} ${r.currency}${r.lead_name ? ' · ' + free(ctx, r.lead_name) : ''}`,
        matched_on: r.matched, updated_at: U.iso(r.updated_at), is_demo: !!r.is_demo,
      }));
    }
    if (types.includes('pool')) {
      const p = new P();
      const L = p.add(like);
      const email = ctx.contacts ? `WHEN r.email ILIKE ${L} THEN 'email'` : '';
      const rows = await ctx.q(
        `SELECT * FROM (
           SELECT r.id, r.name, r.industry, r.country, r.contact_person, r.created_at, r.is_demo, r.email_opt_out,
             CASE WHEN r.name ILIKE ${L} THEN 'name' WHEN r.contact_person ILIKE ${L} THEN 'contact_person'
                  WHEN r.industry ILIKE ${L} THEN 'industry' WHEN array_to_string(r.tags, ' ') ILIKE ${L} THEN 'tags' ${email} END AS matched
           FROM db_records r WHERE ${notDemo(args, 'r')}) x
         WHERE matched IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT ${p.add(args.limit)}`, p.values);
      rows.forEach((r) => results.push({
        type: 'pool', id: r.id, title: r.name,
        subtitle: free(ctx, [r.contact_person, r.industry, r.country].filter(Boolean).join(' · ')) + (r.email_opt_out ? OPTED_OUT_NOTE : ''),
        matched_on: r.matched, updated_at: U.iso(r.created_at), is_demo: !!r.is_demo, contact_flags: contactFlags(r),
      }));
    }
    results.forEach((r) => see(ctx, r.type, r.id));
    return { data: { results }, rows: results.length };
  },
};

// =============================================================================
// Tools 3 and 4: list_pool_contacts, get_pool_contact
// =============================================================================
const POOL_SELECT = `SELECT r.*, u.full_name AS added_by_name, u.initials AS added_by_initials
  FROM db_records r LEFT JOIN users u ON u.id = r.added_by`;

function poolItem(ctx, r) {
  see(ctx, 'pool', r.id);
  const item = {
    id: r.id, name: r.name, contact_person: r.contact_person || '', designation: r.designation || '',
    industry: r.industry || '', country: r.country || '', ...contactFields(ctx, r),
    tags: r.tags || [], email_opt_out: !!r.email_opt_out, consent_source: r.consent_source || '',
    consent_date: U.day(r.consent_date), converted_lead_id: r.converted_lead_id || null,
    added_by: U.person(r.added_by, r.added_by_name, r.added_by_initials), created_at: U.iso(r.created_at),
    is_demo: !!r.is_demo, contact_flags: contactFlags(r),
  };
  if (ctx.contacts) Object.assign(item, social(r));
  return item;
}

const list_pool_contacts = {
  name: 'list_pool_contacts',
  title: 'List Database Pool contacts',
  description: 'Browse the Database Pool (conference contacts) with filters: industry, country, tag, email status, converted or not, date added.',
  inputSchema: {
    type: 'object',
    properties: {
      industry: text(1, 100, 'Industry contains this text, case-insensitive'),
      country: COUNTRY,
      tag: text(1, 40, 'Exact tag, case-insensitive'),
      email_status: { type: 'string', enum: ['can_email', 'opted_out', 'no_email'], description: 'can_email = has email and not opted out' },
      converted: { type: 'boolean', description: 'true: only contacts converted to a lead; false: only not converted' },
      added_from: date('Added on or after this date'),
      added_to: date('Added on or before this date'),
      sort: { type: 'string', enum: ['newest', 'oldest', 'name'], default: 'newest' },
      include_demo: INCLUDE_DEMO,
      limit: LIMIT,
      cursor: CURSOR,
    },
    additionalProperties: false,
  },
  async run(ctx, args) {
    U.checkRange(args.added_from, args.added_to, 'added_from', 'added_to');
    const offset = U.readCursor(this.name, args);
    const p = new P();
    const w = [];
    if (!args.include_demo) w.push('NOT r.is_demo');
    if (args.industry) w.push(`r.industry ILIKE ${p.add('%' + args.industry.replace(/[\\%_]/g, (c) => '\\' + c) + '%')}`);
    if (args.country) w.push(`lower(r.country) = lower(${p.add(args.country)})`);
    if (args.tag) w.push(`EXISTS (SELECT 1 FROM unnest(r.tags) t WHERE lower(t) = lower(${p.add(args.tag)}))`);
    if (args.email_status === 'can_email') w.push(`r.email <> '' AND NOT r.email_opt_out`);
    if (args.email_status === 'opted_out') w.push(`r.email_opt_out`);
    if (args.email_status === 'no_email') w.push(`coalesce(r.email, '') = ''`);
    if (args.converted === true) w.push('r.converted_lead_id IS NOT NULL');
    if (args.converted === false) w.push('r.converted_lead_id IS NULL');
    if (args.added_from) w.push(`r.created_at >= ${p.add(U.lagosDayStart(args.added_from))}`);
    if (args.added_to) w.push(`r.created_at < ${p.add(U.lagosDayStart(U.addDays(args.added_to, 1)))}`);
    const order = { newest: 'r.created_at DESC, r.id DESC', oldest: 'r.created_at ASC, r.id ASC', name: 'lower(r.name) ASC, r.id ASC' }[args.sort];
    const rows = await ctx.q(
      `SELECT x.*, count(*) OVER () AS total FROM (${POOL_SELECT} ${w.length ? 'WHERE ' + w.join(' AND ') : ''}) x
       ORDER BY ${order.replace(/r\./g, 'x.')} LIMIT ${p.add(args.limit)} OFFSET ${p.add(offset)}`, p.values);
    const total = rows.length ? Number(rows[0].total) : await countOnly(ctx, `SELECT count(*)::int AS n FROM db_records r ${w.length ? 'WHERE ' + w.join(' AND ') : ''}`, p.values.slice(0, -2));
    return page(this.name, args, rows.map((r) => poolItem(ctx, r)), total, offset);
  },
};

async function countOnly(ctx, sql, values) {
  return (await ctx.q(sql, values))[0].n;
}

const get_pool_contact = {
  name: 'get_pool_contact',
  title: 'Get a Database Pool contact',
  description: 'One Database Pool contact in full, including notes and the lead it was converted to.',
  inputSchema: { type: 'object', properties: { id: id('Pool contact id') }, required: ['id'], additionalProperties: false },
  async run(ctx, args) {
    const r = (await ctx.q(`${POOL_SELECT} WHERE r.id = $1`, [args.id]))[0];
    if (!r) throw new ToolError('NOT_FOUND', `pool contact ${args.id} was not found`, 'id');
    const data = { ...poolItem(ctx, r), notes: U.cut(free(ctx, r.notes)), converted_lead: null };
    if (r.converted_lead_id) {
      const p = new P();
      const l = (await ctx.q(`SELECT l.id, l.name, l.status, l.is_demo FROM leads l WHERE l.id = ${p.add(r.converted_lead_id)} AND ${leadVisible(ctx, p, 'l.id')}`, p.values))[0];
      if (l) data.converted_lead = { id: l.id, name: l.name, status: l.status, is_demo: !!l.is_demo };
    }
    return { data, rows: 1 };
  },
};

// =============================================================================
// Tools 5 and 6: list_leads, get_lead
// =============================================================================
function leadBase(ctx, r) {
  see(ctx, 'lead', r.id);
  return {
    id: r.id, name: r.name, contact_person: r.contact_person || '', designation: r.designation || '',
    industry: r.industry || '', country: r.country || '', ...contactFields(ctx, r),
    source: r.source, temp: r.temp, status: r.status, product: r.product || '', tags: r.tags || [],
    email_opt_out: !!r.email_opt_out, is_demo: !!r.is_demo, contact_flags: contactFlags(r), owners: owners(r.owners),
    last_action: r.la_date ? { type: r.la_type, date: U.iso(r.la_date), next_action: free(ctx, r.la_next) } : null,
  };
}

const LEAD_SELECT = `SELECT l.*, ${OWNERS_JSON('l.id')} AS owners, la.action_type AS la_type, la.action_date AS la_date, la.next_action AS la_next
  FROM leads l LEFT JOIN LATERAL (SELECT a.action_type, a.action_date, a.next_action FROM lead_actions a WHERE a.lead_id = l.id ORDER BY a.action_date DESC, a.id DESC LIMIT 1) la ON true`;

const list_leads = {
  name: 'list_leads',
  title: 'List leads',
  description: 'List leads with filters: status, temperature, source, country, owner or unowned, tag, product, date created, and leads with no action for N days. Includes owners, last action and counts of open deals and tasks.',
  inputSchema: {
    type: 'object',
    properties: {
      status: enumArr(LEAD_STATUS, 'Lead statuses to include'),
      temp: enumArr(LEAD_TEMP, 'Temperatures to include'),
      source: enumArr(LEAD_SOURCE, 'Sources to include'),
      country: COUNTRY,
      owner_id: id('Only leads owned by this user'),
      unowned: { type: 'boolean', description: 'true: only leads with no owner (not with owner_id)' },
      tag: text(1, 40, 'Exact tag, case-insensitive'),
      product: text(1, 100, 'Product contains this text'),
      created_from: date('Created on or after'),
      created_to: date('Created on or before'),
      no_action_days: { type: 'integer', minimum: 1, maximum: 365, description: 'Only leads whose last action is older than this many days, or that have none' },
      sort: { type: 'string', enum: ['newest', 'oldest', 'last_action', 'name'], default: 'newest' },
      include_demo: INCLUDE_DEMO,
      limit: LIMIT,
      cursor: CURSOR,
    },
    additionalProperties: false,
  },
  async run(ctx, args) {
    if (args.owner_id != null && args.unowned != null) throw new ToolError('INVALID_ARGUMENT', 'owner_id cannot be combined with unowned', 'unowned');
    U.checkRange(args.created_from, args.created_to, 'created_from', 'created_to');
    const offset = U.readCursor(this.name, args);
    const p = new P();
    const w = [leadVisible(ctx, p, 'l.id'), notDemo(args, 'l')];
    if (args.status) w.push(`l.status = ANY(${p.add(args.status)})`);
    if (args.temp) w.push(`l.temp = ANY(${p.add(args.temp)})`);
    if (args.source) w.push(`l.source = ANY(${p.add(args.source)})`);
    if (args.country) w.push(`lower(l.country) = lower(${p.add(args.country)})`);
    if (args.owner_id != null) w.push(`l.id IN (SELECT lead_id FROM lead_owners WHERE user_id = ${p.add(args.owner_id)})`);
    if (args.unowned === true) w.push(`NOT EXISTS (SELECT 1 FROM lead_owners lo2 WHERE lo2.lead_id = l.id)`);
    if (args.unowned === false) w.push(`EXISTS (SELECT 1 FROM lead_owners lo2 WHERE lo2.lead_id = l.id)`);
    if (args.tag) w.push(`EXISTS (SELECT 1 FROM unnest(l.tags) t WHERE lower(t) = lower(${p.add(args.tag)}))`);
    if (args.product) w.push(`l.product ILIKE ${p.add('%' + args.product.replace(/[\\%_]/g, (c) => '\\' + c) + '%')}`);
    if (args.created_from) w.push(`l.created_at >= ${p.add(U.lagosDayStart(args.created_from))}`);
    if (args.created_to) w.push(`l.created_at < ${p.add(U.lagosDayStart(U.addDays(args.created_to, 1)))}`);
    if (args.no_action_days) w.push(`(la.action_date IS NULL OR la.action_date < now() - make_interval(days => ${p.add(args.no_action_days)}))`);
    const order = {
      newest: 'created_at DESC, id DESC', oldest: 'created_at ASC, id ASC',
      last_action: 'la_date DESC NULLS LAST, id DESC', name: 'lower(name) ASC, id ASC',
    }[args.sort];
    const rows = await ctx.q(
      `SELECT x.*, count(*) OVER () AS total,
         (SELECT count(*)::int FROM deals d WHERE d.lead_id = x.id AND d.stage NOT IN ('Lost', 'Invoice Paid')) AS open_deals,
         (SELECT count(*)::int FROM todos t WHERE t.lead_id = x.id AND NOT t.done) AS open_tasks
       FROM (${LEAD_SELECT} WHERE ${w.join(' AND ')}) x
       ORDER BY ${order} LIMIT ${p.add(args.limit)} OFFSET ${p.add(offset)}`, p.values);
    let total = rows.length ? Number(rows[0].total) : 0;
    if (!rows.length && offset > 0) total = await countOnly(ctx, `SELECT count(*)::int AS n FROM (${LEAD_SELECT} WHERE ${w.join(' AND ')}) x`, p.values.slice(0, -2));
    const items = rows.map((r) => ({ ...leadBase(ctx, r), open_deal_count: r.open_deals, open_task_count: r.open_tasks, created_at: U.iso(r.created_at), updated_at: U.iso(r.updated_at) }));
    return page(this.name, args, items, total, offset);
  },
};

const get_lead = {
  name: 'get_lead',
  title: 'Get a lead',
  description: 'One lead with its full history: notes, actions, client responses, deals, tasks and the pool contact it came from.',
  inputSchema: {
    type: 'object',
    properties: {
      id: id('Lead id'),
      history_limit: { type: 'integer', minimum: 1, maximum: 100, default: 50, description: 'Newest actions and responses to return' },
    },
    required: ['id'],
    additionalProperties: false,
  },
  async run(ctx, args) {
    const p = new P();
    const r = (await ctx.q(`${LEAD_SELECT} WHERE l.id = ${p.add(args.id)} AND ${leadVisible(ctx, p, 'l.id')}`, p.values))[0];
    if (!r) throw new ToolError('NOT_FOUND', `lead ${args.id} was not found`, 'id');
    const actions = await ctx.q(
      `SELECT a.*, u.full_name, u.initials FROM lead_actions a LEFT JOIN users u ON u.id = a.done_by
       WHERE a.lead_id = $1 ORDER BY a.action_date DESC, a.id DESC LIMIT $2`, [r.id, args.history_limit]);
    const responses = await ctx.q(
      `SELECT * FROM lead_responses WHERE lead_id = $1 ORDER BY response_date DESC, id DESC LIMIT $2`, [r.id, args.history_limit]);
    const deals = await ctx.q(`SELECT id, title, stage, value, currency, is_demo FROM deals WHERE lead_id = $1 ORDER BY deal_date DESC, id DESC LIMIT 100`, [r.id]);
    const pt = new P();
    const tasks = await ctx.q(
      `SELECT t.id, t.title, t.due_date, t.done, t.is_demo, t.user_id, u.full_name, u.initials FROM todos t LEFT JOIN users u ON u.id = t.user_id
       WHERE t.lead_id = ${pt.add(r.id)} AND ${taskVisible(ctx, pt, 't')} ORDER BY t.done, t.due_date NULLS LAST, t.id DESC LIMIT 100`, pt.values);
    const src = (await ctx.q(`SELECT id FROM db_records WHERE converted_lead_id = $1 ORDER BY id LIMIT 1`, [r.id]))[0];
    const data = {
      ...leadBase(ctx, r),
      created_at: U.iso(r.created_at), updated_at: U.iso(r.updated_at),
      notes: U.cut(free(ctx, r.notes)),
      actions: actions.map((a) => ({ id: a.id, type: a.action_type, description: U.cut(free(ctx, a.description)), next_action: free(ctx, a.next_action), done_by: U.person(a.done_by, a.full_name, a.initials), date: U.iso(a.action_date) })),
      responses: responses.map((x) => ({ id: x.id, summary: U.cut(free(ctx, x.summary)), counter_action: free(ctx, x.counter_action), date: U.iso(x.response_date) })),
      deals: deals.map((d) => (see(ctx, 'deal', d.id), { id: d.id, title: free(ctx, d.title), stage: d.stage, value: U.money(d.value, d.currency), is_demo: !!d.is_demo })),
      tasks: tasks.map((t) => (see(ctx, 'task', t.id), { id: t.id, title: free(ctx, t.title), due_date: U.day(t.due_date), done: !!t.done, is_demo: !!t.is_demo, assignee: U.person(t.user_id, t.full_name, t.initials) })),
      source_pool_contact_id: src ? src.id : null,
    };
    if (ctx.contacts) data.social = social(r);
    return { data, rows: 1 + actions.length + responses.length + deals.length + tasks.length };
  },
};

// =============================================================================
// Tools 7 to 9: list_deals, get_deal, pipeline_summary
// =============================================================================
const DEAL_SELECT = `SELECT d.*, l.name AS lead_name, u.full_name AS cb_name, u.initials AS cb_initials, ${STAGE_SINCE('d')} AS stage_since
  FROM deals d LEFT JOIN leads l ON l.id = d.lead_id LEFT JOIN users u ON u.id = d.created_by`;

function dealItem(ctx, r, today) {
  see(ctx, 'deal', r.id);
  const invoiced = r.stage === 'Invoiced' || r.stage === 'Invoice Paid';
  return {
    id: r.id, title: free(ctx, r.title), product: r.product || '',
    lead: r.lead_id ? { id: r.lead_id, name: r.lead_name || '' } : null,
    stage: r.stage, stage_since: U.iso(r.stage_since), days_in_stage: daysSince(r.stage_since, today),
    value: U.money(r.value, r.currency), amount_paid: U.money(r.amount_paid, r.currency),
    outstanding: U.money(invoiced ? Math.max(0, r.value - r.amount_paid) : 0, r.currency),
    payment_status: r.payment_status, deal_date: U.iso(r.deal_date),
    created_by: U.person(r.created_by, r.cb_name, r.cb_initials), updated_at: U.iso(r.updated_at),
    is_demo: !!r.is_demo,
  };
}

const list_deals = {
  name: 'list_deals',
  title: 'List deals',
  description: 'List deals with filters: stage, payment status, currency, lead, product, value range, deal date, and deals stuck in their stage for N days. Money is per currency; no conversion.',
  inputSchema: {
    type: 'object',
    properties: {
      stage: enumArr(DEAL_STAGE, 'Stages to include'),
      payment_status: enumArr(PAYMENT_STATUS, 'Payment statuses to include'),
      currency: CURRENCY,
      lead_id: id('Only deals of this lead'),
      product: text(1, 100, 'Product contains this text'),
      min_value: { type: 'number', minimum: 0, description: 'Value at least (as stored, no conversion)' },
      max_value: { type: 'number', minimum: 0, description: 'Value at most' },
      deal_from: date('Deal date on or after'),
      deal_to: date('Deal date on or before'),
      stage_older_than_days: { type: 'integer', minimum: 1, maximum: 365, description: 'Only deals in their current stage for longer than this' },
      sort: { type: 'string', enum: ['newest', 'oldest', 'value_desc', 'stage_age'], default: 'newest' },
      include_demo: INCLUDE_DEMO,
      limit: LIMIT,
      cursor: CURSOR,
    },
    additionalProperties: false,
  },
  async run(ctx, args) {
    if (args.min_value != null && args.max_value != null && args.max_value < args.min_value) {
      throw new ToolError('INVALID_ARGUMENT', 'max_value must not be below min_value', 'max_value');
    }
    U.checkRange(args.deal_from, args.deal_to, 'deal_from', 'deal_to');
    const offset = U.readCursor(this.name, args);
    const p = new P();
    const w = [leadVisible(ctx, p, 'd.lead_id'), notDemo(args, 'd')];
    if (args.stage) w.push(`d.stage = ANY(${p.add(args.stage)})`);
    if (args.payment_status) w.push(`d.payment_status = ANY(${p.add(args.payment_status)})`);
    if (args.currency) w.push(`d.currency = ${p.add(args.currency)}`);
    if (args.lead_id != null) w.push(`d.lead_id = ${p.add(args.lead_id)}`);
    if (args.product) w.push(`d.product ILIKE ${p.add('%' + args.product.replace(/[\\%_]/g, (c) => '\\' + c) + '%')}`);
    if (args.min_value != null) w.push(`d.value >= ${p.add(args.min_value)}`);
    if (args.max_value != null) w.push(`d.value <= ${p.add(args.max_value)}`);
    if (args.deal_from) w.push(`d.deal_date >= ${p.add(U.lagosDayStart(args.deal_from))}`);
    if (args.deal_to) w.push(`d.deal_date < ${p.add(U.lagosDayStart(U.addDays(args.deal_to, 1)))}`);
    if (args.stage_older_than_days) w.push(`${STAGE_SINCE('d')} < now() - make_interval(days => ${p.add(args.stage_older_than_days)})`);
    const order = {
      newest: 'deal_date DESC, id DESC', oldest: 'deal_date ASC, id ASC',
      value_desc: 'value DESC, id DESC', stage_age: 'stage_since ASC, id ASC',
    }[args.sort];
    const rows = await ctx.q(
      `SELECT x.*, count(*) OVER () AS total FROM (${DEAL_SELECT} WHERE ${w.join(' AND ')}) x
       ORDER BY ${order} LIMIT ${p.add(args.limit)} OFFSET ${p.add(offset)}`, p.values);
    let total = rows.length ? Number(rows[0].total) : 0;
    if (!rows.length && offset > 0) total = await countOnly(ctx, `SELECT count(*)::int AS n FROM deals d WHERE ${w.join(' AND ')}`, p.values.slice(0, -2));
    const today = U.todayLagos();
    return page(this.name, args, rows.map((r) => dealItem(ctx, r, today)), total, offset);
  },
};

const get_deal = {
  name: 'get_deal',
  title: 'Get a deal',
  description: 'One deal with its stage, value and payment timeline and its tasks.',
  inputSchema: { type: 'object', properties: { id: id('Deal id') }, required: ['id'], additionalProperties: false },
  async run(ctx, args) {
    const p = new P();
    const r = (await ctx.q(`${DEAL_SELECT} WHERE d.id = ${p.add(args.id)} AND ${leadVisible(ctx, p, 'd.lead_id')}`, p.values))[0];
    if (!r) throw new ToolError('NOT_FOUND', `deal ${args.id} was not found`, 'id');
    const events = await ctx.q(
      `SELECT e.*, u.full_name, u.initials FROM deal_events e LEFT JOIN users u ON u.id = e.done_by
       WHERE e.deal_id = $1 ORDER BY e.created_at DESC, e.id DESC LIMIT 200`, [r.id]);
    const pt = new P();
    const tasks = await ctx.q(
      `SELECT t.id, t.title, t.due_date, t.done, t.is_demo FROM todos t WHERE t.deal_id = ${pt.add(r.id)} AND ${taskVisible(ctx, pt, 't')}
       ORDER BY t.done, t.due_date NULLS LAST, t.id DESC LIMIT 100`, pt.values);
    const data = {
      ...dealItem(ctx, r, U.todayLagos()),
      events: events.map((e) => ({ id: e.id, type: e.event_type, detail: U.cut(free(ctx, e.detail)), done_by: U.person(e.done_by, e.full_name, e.initials), at: U.iso(e.created_at) })),
      tasks: tasks.map((t) => (see(ctx, 'task', t.id), { id: t.id, title: free(ctx, t.title), due_date: U.day(t.due_date), done: !!t.done, is_demo: !!t.is_demo })),
    };
    return { data, rows: 1 + events.length + tasks.length };
  },
};

const pipeline_summary = {
  name: 'pipeline_summary',
  title: 'Pipeline summary',
  description: 'Deal count, value and amount paid per stage (optionally per month), per currency, with average days in stage and win rate (Invoice Paid vs Lost). Default range: the last 12 months of deal dates.',
  inputSchema: {
    type: 'object',
    properties: {
      group_by: { type: 'string', enum: ['stage', 'stage_month'], default: 'stage' },
      deal_from: date('Deal date on or after; default 12 months ago'),
      deal_to: date('Deal date on or before; default today'),
      include_closed: { type: 'boolean', default: true, description: 'Include Invoice Paid and Lost' },
      owner_id: id('Only deals whose lead this user owns'),
    },
    additionalProperties: false,
  },
  async run(ctx, args) {
    const today = U.todayLagos();
    const to = args.deal_to || today;
    const from = args.deal_from || U.addDays(to, -365);
    U.checkRange(from, to, 'deal_from', 'deal_to');
    if (!ctx.isAdmin && args.owner_id != null && args.owner_id !== ctx.userId) {
      return { data: { rows: [], totals: [], win_rate: { won: 0, lost: 0, rate: null } }, rows: 0 };
    }
    const p = new P();
    const w = [leadVisible(ctx, p, 'd.lead_id'), 'NOT d.is_demo', `d.deal_date >= ${p.add(U.lagosDayStart(from))}`, `d.deal_date < ${p.add(U.lagosDayStart(U.addDays(to, 1)))}`];
    if (!args.include_closed) w.push(`d.stage NOT IN ('Lost', 'Invoice Paid')`);
    if (args.owner_id != null) w.push(`d.lead_id IN (SELECT lead_id FROM lead_owners WHERE user_id = ${p.add(args.owner_id)})`);
    const monthly = args.group_by === 'stage_month';
    const deals = await ctx.q(
      `SELECT d.stage, d.currency, d.value, d.amount_paid, to_char(d.deal_date AT TIME ZONE 'Africa/Lagos', 'YYYY-MM') AS month, ${STAGE_SINCE('d')} AS since
       FROM deals d WHERE ${w.join(' AND ')}`, p.values);
    const groups = new Map();
    const totals = new Map();
    let won = 0, lost = 0;
    for (const d of deals) {
      const key = [monthly ? d.month : '', d.stage, d.currency].join('|');
      const g = groups.get(key) || { month: d.month, stage: d.stage, currency: d.currency, count: 0, value: 0, paid: 0, days: 0 };
      g.count += 1; g.value += d.value; g.paid += d.amount_paid; g.days += daysSince(d.since, today);
      groups.set(key, g);
      const t = totals.get(d.currency) || { currency: d.currency, count: 0, value: 0, paid: 0 };
      t.count += 1; t.value += d.value; t.paid += d.amount_paid;
      totals.set(d.currency, t);
      if (d.stage === 'Invoice Paid') won += 1;
      if (d.stage === 'Lost') lost += 1;
    }
    const stageIdx = (s) => { const i = DEAL_STAGE.indexOf(s); return i < 0 ? 99 : i; };
    const rows = [...groups.values()]
      .sort((a, b) => (monthly ? a.month.localeCompare(b.month) : 0) || stageIdx(a.stage) - stageIdx(b.stage) || a.currency.localeCompare(b.currency))
      .map((g) => {
        const row = {};
        if (monthly) row.month = g.month;
        Object.assign(row, { stage: g.stage, currency: g.currency, count: g.count, value: U.dec(g.value), paid: U.dec(g.paid), avg_days_in_stage: Math.round((g.days / g.count) * 10) / 10 });
        return row;
      });
    const data = {
      rows,
      totals: [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency)).map((t) => ({ currency: t.currency, count: t.count, value: U.dec(t.value), paid: U.dec(t.paid) })),
      win_rate: { won, lost, rate: won + lost ? Math.round((won / (won + lost)) * 1000) / 1000 : null },
    };
    return { data, rows: rows.length };
  },
};

// =============================================================================
// Tool 10: list_tasks
// =============================================================================
const list_tasks = {
  name: 'list_tasks',
  title: 'List tasks',
  description: 'List to-dos: mine, everyone (admins) or one person (admins); open, done, overdue or due soon; by priority, lead, deal or due date. Overdue uses Africa/Lagos dates.',
  inputSchema: {
    type: 'object',
    properties: {
      scope: { type: 'string', enum: ['mine', 'all', 'user'], description: 'Default all for admins, mine for others' },
      user_id: id('Required when scope is user'),
      state: { type: 'string', enum: ['open', 'done', 'overdue', 'due_soon', 'any'], default: 'open' },
      due_soon_days: { type: 'integer', minimum: 1, maximum: 30, default: 7, description: 'Window for state due_soon' },
      priority: enumArr(PRIORITY, 'Priorities to include'),
      lead_id: id('Only tasks linked to this lead'),
      deal_id: id('Only tasks linked to this deal'),
      due_from: date('Due on or after'),
      due_to: date('Due on or before'),
      sort: { type: 'string', enum: ['due_date', 'priority', 'newest'], default: 'due_date' },
      include_demo: INCLUDE_DEMO,
      limit: LIMIT,
      cursor: CURSOR,
    },
    additionalProperties: false,
  },
  async run(ctx, args) {
    const scope = args.scope || (ctx.isAdmin ? 'all' : 'mine');
    if (scope === 'user' && args.user_id == null) throw new ToolError('INVALID_ARGUMENT', 'user_id is required when scope is user', 'user_id');
    if (scope !== 'user' && args.user_id != null) throw new ToolError('INVALID_ARGUMENT', 'user_id is only allowed when scope is user', 'user_id');
    if (!ctx.isAdmin && scope !== 'mine') throw new ToolError('FORBIDDEN', 'only Admin or Superadmin users can list other people\'s tasks; use scope mine');
    U.checkRange(args.due_from, args.due_to, 'due_from', 'due_to');
    const offset = U.readCursor(this.name, args);
    const today = U.todayLagos();
    const p = new P();
    const T = p.add(today);
    const w = [];
    if (!args.include_demo) w.push('NOT t.is_demo');
    if (scope === 'mine') w.push(`t.user_id = ${p.add(ctx.userId)}`);
    if (scope === 'user') w.push(`t.user_id = ${p.add(args.user_id)}`);
    if (args.state === 'open') w.push('NOT t.done');
    if (args.state === 'done') w.push('t.done');
    if (args.state === 'overdue') w.push(`NOT t.done AND t.due_date < ${T}::date`);
    if (args.state === 'due_soon') w.push(`NOT t.done AND t.due_date >= ${T}::date AND t.due_date <= ${T}::date + ${p.add(args.due_soon_days)}::int`);
    if (args.priority) w.push(`t.priority = ANY(${p.add(args.priority)})`);
    if (args.lead_id != null) w.push(`t.lead_id = ${p.add(args.lead_id)}`);
    if (args.deal_id != null) w.push(`t.deal_id = ${p.add(args.deal_id)}`);
    if (args.due_from) w.push(`t.due_date >= ${p.add(args.due_from)}::date`);
    if (args.due_to) w.push(`t.due_date <= ${p.add(args.due_to)}::date`);
    const pv = new P(); // visibility of linked lead/deal names
    p.values.forEach((v) => pv.add(v));
    const leadVis = leadVisible(ctx, pv, 'l.id');
    const order = {
      due_date: 't.due_date ASC NULLS LAST, t.id DESC',
      priority: "CASE t.priority WHEN 'High' THEN 0 WHEN 'Normal' THEN 1 WHEN 'Low' THEN 2 ELSE 3 END, t.due_date ASC NULLS LAST, t.id DESC",
      newest: 't.created_at DESC, t.id DESC',
    }[args.sort];
    const lim = pv.add(args.limit), off = pv.add(offset);
    const rows = await ctx.q(
      `SELECT t.*, count(*) OVER () AS total, ua.full_name AS a_name, ua.initials AS a_init, uc.full_name AS c_name, uc.initials AS c_init,
         CASE WHEN NOT t.done AND t.due_date < ${T}::date THEN (${T}::date - t.due_date) ELSE 0 END AS overdue_days,
         (SELECT json_build_object('id', l.id, 'name', l.name) FROM leads l WHERE l.id = t.lead_id AND ${leadVis}) AS lead,
         (SELECT json_build_object('id', d.id, 'title', coalesce(nullif(d.title, ''), l.name, '')) FROM deals d LEFT JOIN leads l ON l.id = d.lead_id WHERE d.id = t.deal_id AND ${leadVis}) AS deal
       FROM todos t LEFT JOIN users ua ON ua.id = t.user_id LEFT JOIN users uc ON uc.id = t.created_by
       ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
       ORDER BY ${order} LIMIT ${lim} OFFSET ${off}`, pv.values);
    let total = rows.length ? Number(rows[0].total) : 0;
    if (!rows.length && offset > 0) total = await countOnly(ctx, `SELECT count(*)::int AS n FROM todos t ${w.length ? 'WHERE ' + w.join(' AND ') : ''}`, p.values);
    const items = rows.map((t) => (see(ctx, 'task', t.id), {
      id: t.id, title: free(ctx, t.title), assignee: U.person(t.user_id, t.a_name, t.a_init), priority: t.priority,
      due_date: U.day(t.due_date), overdue_days: Number(t.overdue_days), done: !!t.done, completed_at: U.iso(t.completed_at),
      lead: t.lead || null, deal: t.deal ? { ...t.deal, title: free(ctx, t.deal.title) } : null, created_by: U.person(t.created_by, t.c_name, t.c_init), created_at: U.iso(t.created_at),
      is_demo: !!t.is_demo,
    }));
    return page(this.name, args, items, total, offset);
  },
};

// =============================================================================
// Tool 11: team_overview
// =============================================================================
const team_overview = {
  name: 'team_overview',
  title: 'Team overview',
  description: 'Every team member with roles, open and hot leads they own, open deal value, open and overdue tasks, and activity counts for a period. Admin connections only.',
  needs: 'team',
  inputSchema: {
    type: 'object',
    properties: {
      include_inactive: { type: 'boolean', default: false },
      period: { type: 'string', enum: ['last_7_days', 'last_30_days', 'month_to_date'], default: 'last_30_days', description: 'Period for activity counts' },
    },
    additionalProperties: false,
  },
  async run(ctx, args) {
    const today = U.todayLagos();
    const range = U.periodRange(args.period, today);
    const p = new P();
    const S = p.add(U.lagosDayStart(range.from)), E = p.add(U.lagosDayStart(U.addDays(range.to, 1))), T = p.add(today);
    const rows = await ctx.q(
      `SELECT u.id, u.full_name, u.initials, u.is_active,
         (SELECT coalesce(array_agg(r.name ORDER BY r.name), '{}') FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS roles,
         (SELECT count(*)::int FROM leads l JOIN lead_owners lo ON lo.lead_id = l.id WHERE lo.user_id = u.id AND NOT l.is_demo AND l.status NOT IN ('Converted', 'Lost', 'Disqualified')) AS open_leads,
         (SELECT count(*)::int FROM leads l JOIN lead_owners lo ON lo.lead_id = l.id WHERE lo.user_id = u.id AND NOT l.is_demo AND l.temp = 'Hot' AND l.status NOT IN ('Converted', 'Lost', 'Disqualified')) AS hot_leads,
         (SELECT coalesce(json_agg(json_build_object('currency', x.currency, 'n', x.n, 'v', x.v) ORDER BY x.currency), '[]'::json) FROM (
            SELECT d.currency, count(*)::int AS n, sum(d.value) AS v FROM deals d JOIN lead_owners lo ON lo.lead_id = d.lead_id
            WHERE lo.user_id = u.id AND NOT d.is_demo AND d.stage NOT IN ('Lost', 'Invoice Paid') GROUP BY d.currency) x) AS deals,
         (SELECT count(*)::int FROM todos t WHERE t.user_id = u.id AND NOT t.is_demo AND NOT t.done) AS open_tasks,
         (SELECT count(*)::int FROM todos t WHERE t.user_id = u.id AND NOT t.is_demo AND NOT t.done AND t.due_date < ${T}::date) AS overdue_tasks,
         (SELECT count(*)::int FROM lead_actions a WHERE a.done_by = u.id AND a.action_date >= ${S} AND a.action_date < ${E}
            AND a.lead_id NOT IN (SELECT id FROM leads_all WHERE is_demo)) AS act_actions,
         (SELECT count(*)::int FROM todos t WHERE t.user_id = u.id AND NOT t.is_demo AND t.done AND t.completed_at >= ${S} AND t.completed_at < ${E}) AS act_tasks,
         (SELECT count(*)::int FROM deal_events e WHERE e.done_by = u.id AND e.created_at >= ${S} AND e.created_at < ${E}
            AND e.deal_id NOT IN (SELECT id FROM deals_all WHERE is_demo)) AS act_events,
         greatest((SELECT max(a.action_date) FROM lead_actions a WHERE a.done_by = u.id AND a.lead_id NOT IN (SELECT id FROM leads_all WHERE is_demo)),
                  (SELECT max(e.created_at) FROM deal_events e WHERE e.done_by = u.id AND e.deal_id NOT IN (SELECT id FROM deals_all WHERE is_demo)),
                  (SELECT max(t.completed_at) FROM todos t WHERE t.user_id = u.id AND t.done AND NOT t.is_demo)) AS last_active
       FROM users u ${args.include_inactive ? '' : 'WHERE u.is_active'}
       ORDER BY lower(u.full_name), u.id`, p.values);
    const members = rows.map((r) => (see(ctx, 'user', r.id), {
      id: r.id, full_name: r.full_name, initials: r.initials, roles: r.roles || [], is_active: !!r.is_active,
      open_leads: r.open_leads, hot_leads: r.hot_leads,
      open_deals: { count: (r.deals || []).reduce((s, d) => s + d.n, 0), value: (r.deals || []).map((d) => ({ currency: d.currency, amount: U.dec(d.v) })) },
      tasks: { open: r.open_tasks, overdue: r.overdue_tasks },
      activity: { lead_actions: r.act_actions, tasks_done: r.act_tasks, deal_events: r.act_events },
      last_active_at: U.iso(r.last_active),
    }));
    return { data: { members }, rows: members.length };
  },
};

// =============================================================================
// Tools 12 and 13: recent_activity, stalled_items
// =============================================================================
const ENTITY_TABLE = {
  pool: 'db_records_all', lead: 'leads_all', deal: 'deals_all', task: 'todos_all',
  lead_action: 'lead_actions', lead_response: 'lead_responses', deal_event: 'deal_events',
};
const TABLE_ENTITY = Object.fromEntries(Object.entries(ENTITY_TABLE).map(([k, v]) => [v, k]));
const CHANGE_VALUE_FIELDS = new Set(['status', 'temp', 'source', 'stage', 'payment_status', 'value', 'amount_paid', 'currency', 'priority', 'done', 'due_date', 'tags', 'email_opt_out', 'deleted_at']);

function entityLabel(ctx, entity, row) {
  if (!row) return '';
  switch (entity) {
    case 'pool': case 'lead': return free(ctx, row.name);
    case 'deal': return free(ctx, row.title || row.product || '');
    case 'task': return free(ctx, row.title);
    case 'lead_action': return U.cut(free(ctx, row.description), 80);
    case 'lead_response': return U.cut(free(ctx, row.summary), 80);
    case 'deal_event': return U.cut(free(ctx, row.detail), 80);
    default: return '';
  }
}

const recent_activity = {
  name: 'recent_activity',
  title: 'Recent activity',
  description: 'What changed in the CRM between two times (from the audit log), newest first: which record, insert/update/delete, which fields changed, and old/new values for status-type fields. Personal fields show as changed without values. actor is who made the change and actor_source how (app, ai, system or sql; null for changes recorded before this was tracked).',
  inputSchema: {
    type: 'object',
    properties: {
      since: { type: 'string', format: 'date-time', description: 'Start time, ISO 8601; at most 90 days ago' },
      until: { type: 'string', format: 'date-time', description: 'End time; default now' },
      entity: enumArr(Object.keys(ENTITY_TABLE), 'Record types to include; default all'),
      action: enumArr(['insert', 'update', 'delete'], 'Change types to include'),
      include_demo: INCLUDE_DEMO,
      limit: LIMIT,
      cursor: CURSOR,
    },
    required: ['since'],
    additionalProperties: false,
  },
  async run(ctx, args) {
    const now = Date.now();
    const since = Date.parse(args.since);
    const until = args.until ? Date.parse(args.until) : now;
    if (since > now) throw new ToolError('INVALID_ARGUMENT', 'since must not be in the future', 'since');
    if (since < now - 90 * 86400000) throw new ToolError('INVALID_ARGUMENT', 'since must be at most 90 days ago', 'since');
    if (until <= since) throw new ToolError('INVALID_ARGUMENT', 'until must be after since', 'until');
    const offset = U.readCursor(this.name, args);
    const p = new P();
    const tables = (args.entity || Object.keys(ENTITY_TABLE)).map((e) => ENTITY_TABLE[e]);
    const w = [`a.at >= ${p.add(new Date(since).toISOString())}`, `a.at <= ${p.add(new Date(until).toISOString())}`, `a.table_name = ANY(${p.add(tables)})`];
    const ACT = `CASE WHEN a.action = 'update' AND a.before->>'deleted_at' IS NULL AND a.after->>'deleted_at' IS NOT NULL THEN 'delete' ELSE a.action END`;
    if (args.action) w.push(`${ACT} = ANY(${p.add(args.action)})`);
    if (!args.include_demo) {
      const r = 'coalesce(a.after, a.before)';
      w.push(`NOT coalesce(
           (a.table_name = 'leads_all' AND a.row_id IN (SELECT id::text FROM leads_all WHERE is_demo))
        OR (a.table_name = 'deals_all' AND a.row_id IN (SELECT id::text FROM deals_all WHERE is_demo))
        OR (a.table_name = 'todos_all' AND a.row_id IN (SELECT id::text FROM todos_all WHERE is_demo))
        OR (a.table_name = 'db_records_all' AND a.row_id IN (SELECT id::text FROM db_records_all WHERE is_demo))
        OR (a.table_name IN ('lead_actions', 'lead_responses') AND ${r}->>'lead_id' IN (SELECT id::text FROM leads_all WHERE is_demo))
        OR (a.table_name = 'deal_events' AND ${r}->>'deal_id' IN (SELECT id::text FROM deals_all WHERE is_demo)), false)`);
    }
    if (!ctx.isAdmin) {
      const me = p.add(ctx.userId);
      const owned = `(SELECT lead_id::text FROM lead_owners WHERE user_id = ${me})`;
      const row = `coalesce(a.after, a.before)`;
      w.push(`(a.table_name = 'db_records_all'
        OR (a.table_name = 'leads_all' AND a.row_id IN ${owned})
        OR (a.table_name IN ('lead_actions', 'lead_responses', 'deals_all') AND ${row}->>'lead_id' IN ${owned})
        OR (a.table_name = 'todos_all' AND ${row}->>'user_id' = ${me}::text)
        OR (a.table_name = 'deal_events' AND (SELECT d.lead_id::text FROM deals_all d WHERE d.id = (${row}->>'deal_id')::bigint) IN ${owned}))`);
    }
    const rows = await ctx.q(
      `SELECT a.*, ${ACT} AS act, count(*) OVER () AS total FROM audit_log a WHERE ${w.join(' AND ')}
       ORDER BY a.at DESC, a.id DESC LIMIT ${p.add(args.limit)} OFFSET ${p.add(offset)}`, p.values);
    const actors = new Map();
    const needActors = [...new Set([
      ...rows.map((r) => r.actor_user_id),
      ...rows.filter((r) => ['lead_actions', 'deal_events'].includes(r.table_name)).map((r) => (r.after || r.before || {}).done_by),
    ].filter((x) => x != null))];
    if (needActors.length) {
      (await ctx.q('SELECT id, full_name, initials FROM users WHERE id = ANY($1)', [needActors.map(Number)])).forEach((u) => actors.set(u.id, u));
    }
    const items = rows.map((r) => {
      const entity = TABLE_ENTITY[r.table_name];
      const before = r.before || null, after = r.after || null;
      const changed = [];
      const changes = {};
      if (before && after) {
        for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
          if (k === 'updated_at') continue;
          if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) {
            changed.push(k);
            if (CHANGE_VALUE_FIELDS.has(k)) changes[k] = { from: before[k] ?? null, to: after[k] ?? null };
          }
        }
      }
      let actor = null;
      // C1: who made the change, when recorded (changes after Phase 1.1 C);
      // otherwise the done_by of actions and deal events, as before.
      if (r.actor_user_id != null && actors.get(Number(r.actor_user_id))) {
        const u = actors.get(Number(r.actor_user_id));
        actor = U.person(u.id, u.full_name, u.initials);
      } else if (r.table_name === 'lead_actions' || r.table_name === 'deal_events') {
        const uid = Number((after || before || {}).done_by);
        const u = actors.get(uid);
        if (u) actor = U.person(u.id, u.full_name, u.initials);
      }
      return {
        at: U.iso(r.at), entity, entity_id: r.row_id != null && /^\d+$/.test(r.row_id) ? Number(r.row_id) : r.row_id,
        entity_label: entityLabel(ctx, entity, after || before), action: r.act, changed_fields: changed, changes, actor,
        actor_source: r.actor_source || null,
      };
    });
    // C2: actions and responses count against their lead, deal events against their deal.
    rows.forEach((r) => {
      const row = r.after || r.before || {};
      const e = TABLE_ENTITY[r.table_name];
      if (e === 'lead_action' || e === 'lead_response') see(ctx, 'lead', row.lead_id);
      else if (e === 'deal_event') see(ctx, 'deal', row.deal_id);
      else if (/^\d+$/.test(String(r.row_id))) see(ctx, e, r.row_id);
    });
    const total = rows.length ? Number(rows[0].total) : 0;
    return page(this.name, args, items, total, offset);
  },
};

const stalled_items = {
  name: 'stalled_items',
  title: 'Stalled leads and deals',
  description: 'Open leads nobody has acted on for N days (default Hot and Warm, 7 days) and open deals stuck in the same stage for N days (default 14), longest first.',
  inputSchema: {
    type: 'object',
    properties: {
      lead_days: { type: 'integer', minimum: 1, maximum: 365, default: 7 },
      deal_days: { type: 'integer', minimum: 1, maximum: 365, default: 14 },
      temps: { ...enumArr(LEAD_TEMP, 'Lead temperatures to include; default Hot and Warm') },
      include_demo: INCLUDE_DEMO,
      limit: LIMIT,
    },
    additionalProperties: false,
  },
  async run(ctx, args) {
    const today = U.todayLagos();
    const temps = args.temps || ['Hot', 'Warm'];
    const p = new P();
    const leads = (await ctx.q(
      `SELECT l.id, l.name, l.temp, l.status, l.is_demo, l.email_opt_out, ${OWNERS_JSON('l.id')} AS owners,
         coalesce(la.action_date, l.created_at) AS last, la.next_action
       FROM leads l LEFT JOIN LATERAL (SELECT a.action_date, a.next_action FROM lead_actions a WHERE a.lead_id = l.id ORDER BY a.action_date DESC, a.id DESC LIMIT 1) la ON true
       WHERE l.temp = ANY(${p.add(temps)}) AND l.status NOT IN ('Converted', 'Lost', 'Disqualified') AND ${notDemo(args, 'l')} AND ${leadVisible(ctx, p, 'l.id')}`, p.values))
      .map((r) => ({ id: r.id, name: r.name, temp: r.temp, status: r.status, owners: owners(r.owners), days_idle: daysSince(r.last, today), last_next_action: free(ctx, r.next_action), is_demo: !!r.is_demo, contact_flags: contactFlags(r) }))
      .filter((r) => r.days_idle >= args.lead_days)
      .sort((a, b) => b.days_idle - a.days_idle || a.id - b.id)
      .slice(0, args.limit);
    const p2 = new P();
    const deals = (await ctx.q(
      `SELECT d.id, d.title, d.stage, d.value, d.currency, d.lead_id, d.is_demo, l.name AS lead_name, ${STAGE_SINCE('d')} AS since
       FROM deals d LEFT JOIN leads l ON l.id = d.lead_id
       WHERE d.stage NOT IN ('Lost', 'Invoice Paid') AND ${notDemo(args, 'd')} AND ${leadVisible(ctx, p2, 'd.lead_id')}`, p2.values))
      .map((r) => ({ id: r.id, title: free(ctx, r.title), stage: r.stage, days_in_stage: daysSince(r.since, today), value: U.money(r.value, r.currency), lead: r.lead_id ? { id: r.lead_id, name: r.lead_name || '' } : null, is_demo: !!r.is_demo }))
      .filter((r) => r.days_in_stage >= args.deal_days)
      .sort((a, b) => b.days_in_stage - a.days_in_stage || a.id - b.id)
      .slice(0, args.limit);
    leads.forEach((l) => see(ctx, 'lead', l.id));
    deals.forEach((d) => see(ctx, 'deal', d.id));
    return { data: { leads, deals }, rows: leads.length + deals.length };
  },
};

// =============================================================================
// Tool 14: revenue_report
// =============================================================================
const revenue_report = {
  name: 'revenue_report',
  title: 'Revenue report',
  description: 'Won, invoiced, collected, outstanding and lost money for deals dated in a range, grouped by month, product and/or owner, always per currency (no conversion).',
  inputSchema: {
    type: 'object',
    properties: {
      from: date('Deal date on or after'),
      to: date('Deal date on or before'),
      group_by: { ...enumArr(['month', 'product', 'owner'], 'Grouping; default month. owner needs an admin connection'), default: ['month'] },
      currency: CURRENCY,
    },
    required: ['from', 'to'],
    additionalProperties: false,
  },
  async run(ctx, args) {
    U.checkRange(args.from, args.to, 'from', 'to');
    const g = args.group_by;
    if (g.includes('owner') && !ctx.team) throw new ToolError('FORBIDDEN', 'grouping by owner needs an Admin or Superadmin connection');
    const p = new P();
    const w = [leadVisible(ctx, p, 'd.lead_id'), 'NOT d.is_demo', `d.deal_date >= ${p.add(U.lagosDayStart(args.from))}`, `d.deal_date < ${p.add(U.lagosDayStart(U.addDays(args.to, 1)))}`];
    if (args.currency) w.push(`d.currency = ${p.add(args.currency)}`);
    const deals = await ctx.q(
      `SELECT d.id, d.stage, d.currency, d.value, d.amount_paid, coalesce(nullif(d.product, ''), '(none)') AS product,
         to_char(d.deal_date AT TIME ZONE 'Africa/Lagos', 'YYYY-MM') AS month,
         ${g.includes('owner') ? `coalesce((SELECT json_agg(json_build_object('id', u.id, 'full_name', u.full_name, 'initials', u.initials)) FROM lead_owners lo JOIN users u ON u.id = lo.user_id WHERE lo.lead_id = d.lead_id), '[]'::json)` : `'[]'::json`} AS owners
       FROM deals d WHERE ${w.join(' AND ')}`, p.values);
    const blank = () => ({ deals_won: 0, won: 0, inv: 0, col: 0, lost_count: 0, lost: 0 });
    const add = (acc, d) => {
      const invoiced = d.stage === 'Invoiced' || d.stage === 'Invoice Paid';
      if (d.stage === 'Invoice Paid') { acc.deals_won += 1; acc.won += d.value; }
      if (invoiced) { acc.inv += d.value; acc.col += d.amount_paid; }
      if (d.stage === 'Lost') { acc.lost_count += 1; acc.lost += d.value; }
    };
    const groups = new Map();
    const totals = new Map();
    for (const d of deals) {
      const owners = g.includes('owner') ? (d.owners.length ? d.owners : [null]) : [null];
      for (const o of owners) {
        const key = [g.includes('month') ? d.month : '', g.includes('product') ? d.product : '', o ? o.id : '', d.currency].join('|');
        const acc = groups.get(key) || { ...blank(), month: g.includes('month') ? d.month : null, product: g.includes('product') ? d.product : null, owner: o ? U.person(o.id, o.full_name, o.initials) : null, currency: d.currency };
        add(acc, d);
        groups.set(key, acc);
      }
      const t = totals.get(d.currency) || { ...blank(), currency: d.currency };
      add(t, d);
      totals.set(d.currency, t);
    }
    const rows = [...groups.values()]
      .sort((a, b) => String(a.month || '').localeCompare(String(b.month || '')) || String(a.product || '').localeCompare(String(b.product || ''))
        || String(a.owner ? a.owner.full_name : '').localeCompare(String(b.owner ? b.owner.full_name : '')) || a.currency.localeCompare(b.currency))
      .map((a) => ({
        month: a.month, product: a.product, owner: a.owner, currency: a.currency,
        deals_won: a.deals_won, won_value: U.dec(a.won), invoiced_value: U.dec(a.inv), collected: U.dec(a.col),
        outstanding: U.dec(Math.max(0, a.inv - a.col)), lost_count: a.lost_count, lost_value: U.dec(a.lost),
      }));
    const data = {
      rows,
      totals: [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency))
        .map((t) => ({ currency: t.currency, won_value: U.dec(t.won), collected: U.dec(t.col), outstanding: U.dec(Math.max(0, t.inv - t.col)) })),
    };
    return { data, rows: rows.length };
  },
};

// Phase 2 (spec v1.0) tools, and the CEO brief blocks they feed.
const INSIGHT = require('./tools-insight')({ U, P, see, free, notDemo, leadVisible, taskVisible, contactFlags, daysSince });

const TOOLS = [
  ceo_brief, search, list_pool_contacts, get_pool_contact, list_leads, get_lead,
  list_deals, get_deal, pipeline_summary, list_tasks, team_overview, recent_activity,
  stalled_items, revenue_report,
  // Phase 2 (spec v1.0)
  ...INSIGHT,
];

module.exports = { TOOLS, TOOL_MAP: Object.fromEntries(TOOLS.map((t) => [t.name, t])), BRIEF_V12_KEYS, BRIEF_V12_NOTE };
