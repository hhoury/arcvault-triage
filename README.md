# ArcVault Request Triage

An n8n workflow that receives customer Requests from ArcVault's three Channels (Email, Web Form and Support Portal) at one webhook. `GLOSSARY.md` defines the domain terms, and `docs/adr/` records the design decisions.

The webhook currently enforces the Request contract below and returns the accepted Request. It does not classify or route Requests yet.

## Run it

You need Docker (Docker Desktop on Windows or macOS) running, and Node.js 20 or later.

```sh
node scripts/setup.mjs
```

Setup is safe to re-run. It:
1. creates `.env` from `.env.example`, generating the n8n encryption key and an owner login (a placeholder email and a random password)
2. starts n8n 2.50.9 with Docker Compose, on `localhost:5678` only and in UTC
3. creates the n8n owner login, unless one exists
4. imports the workflow from `workflows/arcvault-triage.json` and publishes it

Open the editor at <http://localhost:5678> and log in with `N8N_OWNER_EMAIL` and `N8N_OWNER_PASSWORD` from `.env`.

Then check the webhook against the Request contract:

```sh
node scripts/replay.mjs
```

The replay tool posts invalid payloads. Each must get a 400 that names exactly its invalid fields and must leave no file in `records/`. The tool exits non-zero when any check fails.

To stop n8n, run `docker compose stop`. To start over, delete the `.n8n` folder and run setup again.

## The webhook

`POST http://localhost:5678/webhook/arcvault/requests`, with a JSON body:

| Field | Rule |
|---|---|
| `request_id` | Required. 1–64 characters: letters, digits, `.`, `_` and `-`, starting with a letter or digit. It will name the Triage Record's file, so this character set is what blocks path traversal. |
| `channel` | Required. Exactly `Email`, `Web Form` or `Support Portal`. |
| `message` | Required. 1–5,000 characters after trimming. |
| `received_at` | Optional. ISO-8601 extended format with a UTC offset: `YYYY-MM-DDTHH:MM`, then optional seconds and fraction, then `Z` or `±HH:MM`, such as `2026-12-12T09:30:00Z`. A time without an offset is rejected, because it cannot be converted to UTC. When the field is absent or null, it defaults to the arrival time. |

Other fields are ignored.

**200** returns the accepted Request: the four fields, with `message` trimmed and `received_at` in UTC.

```json
{ "request_id": "msg-1042", "channel": "Email", "message": "The dashboard will not load.", "received_at": "2026-12-12T09:30:00.000Z" }
```

**400** lists every invalid field:

```json
{
  "error": "invalid_request",
  "problems": [
    { "field": "channel", "detail": "Required: exactly one of Email, Web Form, Support Portal." },
    { "field": "message", "detail": "Required: the text of the Request, not empty after trimming." }
  ]
}
```

A body that is not valid JSON gets n8n's own 422 before the workflow runs.

## Repository layout

| Path | What it holds |
|---|---|
| `compose.yaml` | n8n, pinned to 2.50.9 |
| `workflows/arcvault-triage.json` | The workflow export, and the source of truth for the workflow |
| `scripts/setup.mjs` | The setup command |
| `scripts/replay.mjs` | The replay tool |
| `records/` | The only folder the workflow may write to |
| `.env.example` | The environment variables, without values |
| `.env`, `.n8n/` | Secrets and n8n's data. Both are local and gitignored. |
