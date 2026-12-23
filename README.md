# Fillout MCP — read-only proof of concept

> **Unofficial demo.** An independent proof of concept, not a Fillout product
> and not affiliated with Fillout. It shows what an official Fillout MCP
> server could look like — and it already works.

Typeform and Tally ship official MCP servers, so their users can ask Claude
or ChatGPT about responses without leaving the chat. This demo gives Fillout
the same capability, read-only: list forms, inspect questions, search and
summarize submissions. **GET requests only — nothing can be created, edited
or deleted, and your API key never leaves your machine.**

*14 passing tests, MIT licensed. A founding-pilot offer to make this
Fillout's official server is at the [bottom](#from-demo-to-official-the-roadmap).*

## See it run (30 seconds, no account)

```bash
npm install && npm run demo
```

Real output from that command (mock fixture data):

```text
Fillout MCP demo (mock data, read-only)

User: What forms do I have in Fillout?
Assistant calls list_forms({})
- Customer feedback (formId: demo-feedback)
- Event registration (formId: demo-event)

User: How many responses did the feedback form get, and is everyone answering?
Assistant calls submission_summary({"formId":"demo-feedback"})
Total submissions matching: 3
Sampled for breakdown: 3 most recent
Most recent submission: 2026-12-22T09:40:00.000Z
Answers per question (in sample):
- How would you rate us?: 3
- What should we improve?: 3
- Email: 3

User: Show me the feedback that mentions CSV.
Assistant calls list_submissions({"formId":"demo-feedback","search":"CSV","sort":"desc"})
2 submission(s) match; showing 2 (page count: 1).

Submission sub-003 at 2026-12-22T09:40:00.000Z
- How would you rate us?: 5
- What should we improve?: CSV export would save us an hour a week.
- Email: cy@example.com
... (one more matching submission in the full output)
```

## Tools

All five tools are annotated `readOnlyHint: true` / `destructiveHint: false`;
the server only ever issues `GET` requests to Fillout's documented Forms API
(endpoints verified against Fillout's official API reference, 2026-12-23).

| Tool | What it does |
| --- | --- |
| `list_forms` | List forms in the account (name + formId) |
| `get_form` | Form metadata: questions, calculations, URL parameters, scheduling/payment fields |
| `list_submissions` | Submissions with date-range, text-search, sort and pagination filters |
| `get_submission` | One submission in full |
| `submission_summary` | Total count in a date range + per-question answer counts |

## Use it with your real Fillout account

Requirements: Node.js 18+.

```bash
npm install
npm run build
```

1. In Fillout, open your organization name → **Settings → Developer → API
   key** and copy the key (available on every plan, including Free).
2. Pass it via environment variable — never commit it:

```bash
FILLOUT_API_KEY=<your-key> npm start
```

EU-hosted organizations: also set
`FILLOUT_BASE_URL=https://eu-api.fillout.com/v1/api`.

### Connect Claude Desktop

Add to `claude_desktop_config.json` (adjust the path):

```json
{
  "mcpServers": {
    "fillout-demo": {
      "command": "node",
      "args": ["/absolute/path/to/fillout-mcp-demo/dist/index.js"],
      "env": { "FILLOUT_API_KEY": "<your-key>" }
    }
  }
}
```

For mock mode, replace the env with `{ "FILLOUT_MOCK": "1" }` and ask about
the "Customer feedback" form.

### Connect Cursor

Add to `.cursor/mcp.json` with the same shape as above.

### Try asking

- "List my Fillout forms."
- "How many submissions did the feedback form get in the last 7 days? Summarize the main themes."
- "Find submissions mentioning 'CSV' and show me what they said."

## Security model

- **Read-only by construction.** Only these endpoints are implemented:
  `GET /forms`, `GET /forms/{formId}`, `GET /forms/{formId}/submissions`,
  `GET /forms/{formId}/submissions/{submissionId}`. There is no code path
  that issues a write request. The API's `includeEditLink` parameter is
  deliberately not exposed — an edit link is a write capability.
- **Your key stays local.** Read from `FILLOUT_API_KEY`, sent only to
  `api.fillout.com` (or the EU base URL you configure), never logged.
- **Know the key's blast radius.** Per Fillout's docs, the API key is
  organization-wide and cannot be scope-limited — the same key could create
  or delete submissions via other endpoints. This server never does, but
  treat the key like a password. Community MCP servers ask users to hand
  this key to a third-party host; that trust gap is exactly what an
  official server with OAuth and read-only scopes would close.
- **Failure behavior.** 15s request timeout; bounded retries (2, with
  backoff and `Retry-After` support) on `429`/`5xx` only; `401`/`403`/`404`
  fail fast with a hint telling you what to fix. Fillout's limit is
  5 requests/second per key.

## From demo to official: the roadmap

| | This demo | Founding pilot | Official hosted version |
| --- | --- | --- | --- |
| Auth | API key in local config | API key, documented setup | OAuth sign-in, per-user, revocable* |
| Permissions | Read-only by code discipline | Read-only, audited tool set | Read-only scopes enforced server-side* |
| Hosting | User's machine (stdio) | Packaged stdio release | Hosted remote endpoint, zero install |
| Distribution | Manual config JSON | MCP Registry + Smithery listing | Claude / ChatGPT connector directories |
| Maintenance | Snapshot | 3 months included | Spec updates, monitoring, support |

\* OAuth and server-enforced scopes need cooperation with Fillout's own auth
system; scope and timeline are agreed with the Fillout team before work
starts — no promises the API can't keep.

**Founding pilot — $590 fixed, 7 days, no hourly billing.** For the first
few SaaS teams: this demo hardened into a production-ready read-only server
(stdio package) that Fillout can ship under its own name, Registry/Smithery
listing, setup docs for Claude and Cursor, and an acceptance checklist agreed
up front — paid 50% on start, 50% only after the checklist passes. Three
months of maintenance included, then $99/month, cancel anytime. The hosted
OAuth version (which is also what ChatGPT connectors require) is a second
phase, quoted fixed after a short scoping call (typically ~$1,490).

## Development

```bash
npm run demo    # mock-mode conversation, no account needed
npm test        # 14 unit tests (mock client + stubbed fetch)
npm run build   # TypeScript -> dist/
```

Layout: `src/fillout.ts` (API client + mock + formatting),
`src/tools.ts` (MCP tool registration), `src/index.ts` (stdio entry),
`scripts/demo.ts`, `test/tools.test.ts`.

MIT licensed. Built by [Den](https://github.com/Yoran-Den).
