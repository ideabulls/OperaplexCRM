# AI access (MCP) — Phase 1

OperaplexCRM can be connected to Claude or ChatGPT as a **read-only** MCP
server. The contract is "OperaplexCRM MCP tool specification v1.0" (frozen
2026-12-15). Code: `lib/ai/` (OAuth, MCP endpoint, 14 tools) and
`routes/ai.js` (Connected AI apps page).

## One-time setup

1. Supabase → SQL Editor → run `supabase/migrations/0006_ai_access.sql`.
   The last lines list five new `ai_` tables and the **AI Assistant** role.
2. Deploy (merge the PR). No new Vercel settings are needed.
   Optional: set `PUBLIC_BASE_URL=https://operaplex-crm.vercel.app` if the app
   is ever reached through more than one address.

## Who can connect

The Superadmin, or an Admin who also holds the **AI Assistant** role (User
Management → edit user → tick the role). They see **Connected AI apps** in the
sidebar.

## Connecting Claude

1. Claude → Settings → Connectors → **Add custom connector**.
2. Name: OperaplexCRM. URL: `https://operaplex-crm.vercel.app/mcp`.
3. Press Connect. A CRM page opens: sign in and press **Allow**.
   The Superadmin can tick "Also show full emails, phone numbers and social
   links"; otherwise those are masked for the AI.

## Addresses

| Path | What |
| --- | --- |
| `/mcp` | MCP endpoint (POST, JSON-RPC, bearer token) |
| `/.well-known/oauth-protected-resource` | where to sign in |
| `/.well-known/oauth-authorization-server` | OAuth server metadata |
| `/oauth/register` | dynamic client registration |
| `/oauth/authorize` | CRM sign-in and Allow page (PKCE S256 only) |
| `/oauth/token` | tokens: access 1 hour, refresh 30 days (rotated) |

## Safety

- Every tool runs in a `READ ONLY` database transaction with a 10 second limit.
- Limits: 60 calls a minute and 2,000 a day per connection, 120 a minute per
  user; 500 rows and 256 KB per answer.
- Every call is written to `ai_requests` (kept 365 days) and shown to the
  Superadmin on the Connected AI apps page.
- Disconnecting a connection, making its user Inactive, or removing the
  role stops it from the next call.
- Never returned: password hashes, sessions, tokens, the exports table, audit
  rows for users and roles.
