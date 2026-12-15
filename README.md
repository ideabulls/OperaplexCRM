# NexusCRM

## Run

```bash
npm install
npm start
```

Then open http://localhost:3000

Log in with your own account. Never publish real usernames or passwords here.

Tests: `npm test` (needs a local Postgres in `TEST_DATABASE_URL`; never the live database). See [tests/README.md](tests/README.md).

> If `npm install` fails with a 403 from `registry.npmmirror.com`, delete `package-lock.json` and run `npm install` again — it resolves against the public npm registry.

## Feature overview

### Database Pool ("Data")
- Records carry **Name of Contact Person** and **Designation** fields.
- **Click any record row to edit** (or the ✏️ Edit button).
- **CSV Import**: **📤 Import CSV** bulk-uploads records; **⬇️ CSV Template** downloads a sample.
  Columns: `Name, Contact Person, Designation, Email, Phone, Industry, Notes` (header matching is flexible/case-insensitive; only `Name` is required).
- **Convert to Lead** asks for **Product / Services**; contact, designation and industry are preserved into the lead notes.

### Leads
- Leads carry **Product / Services** (editable, with autocomplete).
- **A lead is reusable**: it is *not* consumed and can spawn **multiple deals** over time.
- A lead shows a **💎 Matured** badge once it has at least one deal.

### Deals
A **Deal** represents money on a lead once it is quoted for a product/service.
- Created from the lead detail (**＋ Create Deal**) or the **Deals** page (**＋ New Deal**, pick a lead).
- Fields: Product/Services, **Deal Value** (required, > 0), **Currency**, **Stage**, Deal Date, invoice payment.
- **Stages**: Quoted → Negotiated → Invoiced → Invoice Paid (plus **Lost**, excluded from closed totals).
- **Invoice payment** (shown once stage is *Invoiced* or *Invoice Paid*): just enter the **Amount Collected**. The status is derived automatically — `0` = **Unpaid**, **less than the deal value** = **Partially Paid (with amount and %)**, **equal to the value** = **Fully Paid**. Quick buttons (Unpaid / Mark Fully Paid) are provided; choosing the *Invoice Paid* stage pre-fills full collection.
- **Deal timeline**: every deal records a timeline — created, stage changes, payment updates. Click a deal (Deals page row, or the **Timeline** button on a deal in the lead detail) to view it with its full timeline.
- **Multi-currency**: NGN, USD, EUR, INR, GBP and many more are built in, and **any currency code can be typed**. Amounts are **always grouped per currency and never summed across currencies**.

### My Tasks / To-Dos
Each user has their own personal task list, so stakeholders see their own to-dos when they log in.
- **My Tasks page**: quick-add a task (with optional due date, priority, and a linked lead), and see tasks grouped into **Overdue / Today / Upcoming / No date / Completed**. Tick the checkbox to complete.
- **Daily view**: the **Dashboard** shows a "My Tasks — Today & Overdue" card, and the sidebar **My Tasks** badge counts your due/overdue items — so each day's list is front and centre at login.
- **Per Lead / per Deal**: every Lead detail and every Deal timeline has a **My To-Dos** box. Each person only sees and manages *their own* tasks against that lead/deal.
- **Admin oversight**: Admin/Superadmin get a scope selector on the My Tasks page — **My tasks**, **Everyone (team)** (grouped per member), or a specific member — and can also create a task on behalf of a member. Non-admins only ever see their own tasks (enforced server-side).

### Contributor evaluation
- Every contributor (a lead's owners) is credited the **closed deal value** of deals they are on.
- Shown on the **Dashboard** ("Top Contributors") and in **Reports** ("Contributor Evaluation").

### Dashboard
- Charts for temperature, status and **Leads by Product / Services**.
- **Closed Deals by Currency** (total + collected per currency) and **Top Contributors**.

### Reports
- **Closed Amount (by date range)** — pick **From / To**; shows, **per currency**, the deal count, a breakdown by stage (Quoted / Negotiated / Invoiced / Invoice Paid), **Total Closed**, and **Collected**.
  "Closed" = any deal at stage Quoted, Negotiated, Invoiced or Invoice Paid.
- **Contributor Evaluation** (also date-filtered).
- Report by Product / Services and an All Leads Summary.

## Install as an app (PWA)

The frontend is a Progressive Web App, so it can be added to a phone's home screen and launched like a native app (full-screen, own icon, offline app-shell).

- **Android (Chrome/Edge):** open the site → tap the **⬇️ Install app** button that appears, or use the browser menu → *Install app / Add to Home screen*.
- **iPhone/iPad (Safari):** open the site → **Share** → **Add to Home Screen**.
- Once installed it launches standalone with the NexusCRM icon. The login screen and app shell work offline; live data (leads/deals/reports) still needs a connection to the server.

**Important — HTTPS is required.** Browsers only enable install + service worker on a **secure context**: `https://…` or `http://localhost`. Plain `http://<LAN-IP>:3000` from a phone will load but will *not* be installable. To test/use it on phones, serve over HTTPS — e.g. put it behind a reverse proxy with a certificate, or expose it with a tunnel such as `cloudflared tunnel --url http://localhost:3000` or `ngrok http 3000`, then open the https URL on the phone.

PWA files: `public/manifest.webmanifest`, `public/sw.js`, and the `public/icon-*.png` / `apple-touch-icon.png` icons.

## Data model / migrations
- Added `leads.product`, `db_records.contact_person`, `db_records.designation`, a **`deals`** table, and a **`deal_events`** (timeline) table.
- On startup the app auto-creates/migrates these on any existing `crm.db` (no data loss). The bundled `crm.db` is freshly seeded with sample leads, contacts, **multi-currency deals** (including a reused lead, a partially-paid invoice and a fully-paid one) and their **timelines**.

## Notes on contributor crediting
Each contributor is credited the **full** value of every closed deal they own (a "who is involved in the big deals" view), so the same deal counts toward each of its owners. If you prefer the value **split equally** among a deal's owners, that's a one-line change — ask and I'll switch it.
