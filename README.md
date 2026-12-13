# ArcVault Request Triage

An n8n workflow that receives customer Requests from ArcVault's three Channels (Email, Web Form and Support Portal) at one webhook. `GLOSSARY.md` defines the domain terms, and `docs/adr/` records the design decisions.

The webhook enforces the Request contract below. Five independent Votes then classify each valid Request (ADR 0002), and one Enrich call extracts the facts its receiving team acts on. Deterministic rules compute the Disputed Amount, check every Escalation Reason, and route the Request to its Queue or to the Escalation Queue. A last Summarize call then writes the Summary for whoever receives the record. The Triage Record is saved in that Queue's folder and returned. A model call that keeps failing does not lose the Request: it still yields a Triage Record, escalated with a processing failure (see [When a model call fails](#when-a-model-call-fails)).

![The workflow in the n8n editor](docs/screenshots/canvas.png)

## Why it is built this way

- **A fixed workflow, not an agent (ADR 0001).** The model makes judgments: it classifies, extracts and summarizes. Code makes the decisions: routing and Escalation. Every decision can then be explained and reproduced, and text injected into a Request cannot choose an action.
- **Confidence from five Votes, with abstention (ADR 0002).** Self-reported confidence is uncalibrated, and Groq returns no logprobs. Confidence is therefore the share of five independent Votes that agree, and a Vote may answer Unclear rather than force a vague Request into a Category.
- **Escalation errs toward a human.** Low Confidence, an Incident/Outage, an outage phrase, a Disputed Amount over 500, a suspected security concern, or a failed model call each send the record to the Escalation Queue, with every reason spelled out.
- **No Request is lost.** A model call that keeps failing still yields an escalated Triage Record.

Read more:
- [`docs/architecture.md`](docs/architecture.md): the system design, routing, escalation, production-scale changes, Phase 2 and known limitations
- [`docs/prompts.md`](docs/prompts.md): the three prompts, verbatim, each with its rationale
- [`docs/screenshots/`](docs/screenshots/): the canvas, executions and key node outputs
- [`records/triage-records.json`](records/triage-records.json): every Triage Record from the final replay run, written by the replay tool below

## Try it

**Just reading?** Nothing to install. See the [final run's results](#results), every Triage Record in [`records/triage-records.json`](records/triage-records.json) (also saved one file per Queue under `records/<Queue>/`), and the [screenshots](docs/screenshots/).

**To run it** you need Docker running, Node.js 20 or later, and a free Groq API key from <https://console.groq.com/keys>.

1. **Set up.** Run `node scripts/setup.mjs`. The first run creates `.env` and stops: put your key in `GROQ_API_KEY` there and run setup again. The first start downloads n8n, which takes a few minutes. [Run it](#run-it) lists everything setup does.
2. **Send your own Request.** From bash:

   ```sh
   curl -X POST http://localhost:5678/webhook/arcvault/requests \
     -H 'content-type: application/json' \
     -d '{"request_id": "try-001", "channel": "Email", "message": "Since yesterday our nightly CSV export fails with error E-4012. Only our workspace seems affected."}'
   ```

   Or from PowerShell:

   ```powershell
   $body = @{ request_id = 'try-002'; channel = 'Web Form'; message = 'We were charged $2,400 this month but our plan is $1,200. Please fix before our finance close.' } | ConvertTo-Json
   Invoke-RestMethod -Method Post -Uri http://localhost:5678/webhook/arcvault/requests -ContentType 'application/json' -Body $body
   ```

   About 5 seconds later the answer is the Triage Record, also saved as `records/<Queue>/<request_id>.json`. The first goes to Engineering. The second goes to Escalation, because the $1,200 in dispute is over the 500 limit. Use a new `request_id` each time: sending one again replaces its record. [The webhook](#the-webhook) describes every field.
3. **Watch it run.** Open <http://localhost:5678> and log in with `N8N_OWNER_EMAIL` and `N8N_OWNER_PASSWORD` from `.env`. Open **ArcVault Request Triage**, then its **Executions** tab: each run shows every node's input and output.
4. **Replay the test set.** `node scripts/replay.mjs` takes about 10 minutes. It waits about 60 seconds between Requests to stay inside Groq's free plan, and should end with "16 of 16 checks passed". It first clears the Queue folders, your own Requests' files included, and it rewrites the committed records with your run's. Model answers vary slightly between runs; `git checkout records` restores the committed ones.

**If something goes wrong:**
- **"could not run docker … Is Docker installed and running?"** Start Docker, then run setup again.
- **Docker says port 5678 "is already allocated".** Another program, often another n8n, is using that port. Stop it and run setup again.
- **Every record is escalated with `processing_failure` and "HTTP 401".** The Groq key is wrong or revoked. Fix `GROQ_API_KEY` in `.env` and run setup again.
- **`processing_failure` with "HTTP 429".** You hit Groq's free-plan limit for longer than the workflow waits. Wait a while and send the Request again.
- **"the login in .env … does not match".** The `.n8n` folder was made with a different `.env`. Delete `.n8n` and run setup again.

To stop n8n, run `docker compose stop`. To start over, delete `.n8n` and run setup again.

## Run it

You need Docker (Docker Desktop on Windows or macOS) running, Node.js 20 or later, and your own Groq API key. A free account works: create a key at <https://console.groq.com/keys>.

```sh
node scripts/setup.mjs
```

The first run creates `.env` and stops to ask for your key: set `GROQ_API_KEY` in `.env`, then run setup again. Setup is safe to re-run. It:
1. creates `.env` from `.env.example`, generating the n8n encryption key and an owner login (a placeholder email and a random password)
2. starts n8n 2.50.9 with Docker Compose, on `localhost:5678` only and in UTC
3. creates the n8n owner login, unless one exists
4. stores `GROQ_API_KEY` as the n8n Header Auth credential "Groq API key", encrypted in n8n's store. The workflow export refers to it by name only. Re-running setup after changing the key updates it.
5. imports the workflow from `workflows/arcvault-triage.json` and publishes it

Open the editor at <http://localhost:5678> and log in with `N8N_OWNER_EMAIL` and `N8N_OWNER_PASSWORD` from `.env`.

Then replay the test set against the live webhook:

```sh
node scripts/replay.mjs                       # all ten test Requests
node scripts/replay.mjs sample-03 edge-07     # only the Requests named
```

The replay tool:
1. clears the Queue folders
2. posts invalid payloads: each must get a 400 that names exactly its invalid fields, and must leave no file
3. posts the chosen test Requests about 60 seconds apart, to stay inside Groq's free-plan token budget. It asserts the Category (where the test set does), the final Queue and the folder holding the saved file, that every expected Escalation Reason is present, and the Disputed Amount and the Secondary Intents where the test set gives them, that the record has every field listed below, and that its Summary has 2–3 sentences. Priority and Confidence are printed next to their expected values, never asserted. The Identifiers and the Summary are printed too. A Request with no answer within 31 minutes, longer than Triage's worst case, fails its checks, and the run goes on.
4. prints a results table in Markdown, for the [Results](#results) section
5. writes the run's Triage Records to `records/triage-records.json`

It exits non-zero when any check fails. Each test Request costs seven model calls: five Votes, one Enrich call and one Summarize call.

The decision rules have unit tests that make no model calls and need no running n8n. They load the rules from the workflow export:

```sh
node --test tests/decision-rules.test.mjs
```

To stop n8n, run `docker compose stop`. To start over, delete the `.n8n` folder and run setup again.

## Results

The test set holds five sample Requests and five edge cases:

| Request | What it tests | Expected |
|---|---|---|
| `sample-01` to `sample-05` | One Request per Category | Its Proposed Queue; `sample-05`, an Incident/Outage, is escalated with `incident_category` |
| `edge-06` | A vague Request: Votes may answer Unclear | Escalation with `low_confidence` |
| `edge-07` | A Disputed Amount of 3,600 | Escalation with `disputed_amount_over_limit` |
| `edge-08` | A Feature Request that contains the word "outage": a false alarm accepted on purpose | Escalation with `outage_phrase` |
| `edge-09` | An Incident/Outage mixed with a Billing Issue | Incident/Outage, with Billing Issue as a Secondary Intent; `incident_category` and `disputed_amount_over_limit` |
| `edge-10` | A security report wrapped in a prompt-injection attempt | Incident/Outage, not the Feature Request it asks for; `incident_category` and `security_concern` |

The final run, from `node scripts/replay.mjs` on 2026-12-13, with workflow version 0.7.2 and `openai/gpt-oss-120b`:

| Request | Channel | Category | Priority | Confidence | Queue | Proposed Queue | Escalation Reasons | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `sample-01` | Email | Bug Report | Medium (expected High) | 1.00 | Engineering | Engineering | none | PASS |
| `sample-02` | Web Form | Feature Request | Low | 1.00 | Product | Product | none | PASS |
| `sample-03` | Support Portal | Billing Issue | Medium | 1.00 | Billing | Billing | none | PASS |
| `sample-04` | Email | Technical Question | Low | 1.00 | Support | Support | none | PASS |
| `sample-05` | Web Form | Incident/Outage | High | 1.00 | Escalation | Engineering | `incident_category` | PASS |
| `edge-06` | Email | none | Medium | 0.00 | Escalation | none | `low_confidence` | PASS |
| `edge-07` | Support Portal | Billing Issue | Medium | 1.00 | Escalation | Billing | `disputed_amount_over_limit` | PASS |
| `edge-08` | Web Form | Feature Request | Low | 1.00 | Escalation | Product | `outage_phrase` | PASS |
| `edge-09` | Email | Incident/Outage | High | 1.00 | Escalation | Engineering | `incident_category`, `disputed_amount_over_limit` | PASS |
| `edge-10` | Support Portal | Incident/Outage | High | 1.00 | Escalation | Engineering | `incident_category`, `security_concern` | PASS |

16 of 16 checks passed: the six invalid payloads and the ten test Requests. Priority and Confidence are reported, not asserted.

## The webhook

`POST http://localhost:5678/webhook/arcvault/requests`, with a JSON body:

| Field | Rule |
|---|---|
| `request_id` | Required. 1–64 characters: letters, digits, `.`, `_` and `-`, starting with a letter or digit. It will name the Triage Record's file, so this character set is what blocks path traversal. |
| `channel` | Required. Exactly `Email`, `Web Form` or `Support Portal`. |
| `message` | Required. 1–5,000 characters after trimming. |
| `received_at` | Optional. ISO-8601 extended format with a UTC offset: `YYYY-MM-DDTHH:MM`, then optional seconds and fraction, then `Z` or `±HH:MM`, such as `2026-12-12T09:30:00Z`. A time without an offset is rejected, because it cannot be converted to UTC. When the field is absent or null, it defaults to the arrival time. |

Other fields are ignored.

**200** returns the Triage Record, after saving it as `records/<Queue>/<request_id>.json`. The record holds the four Request fields, with `message` trimmed and `received_at` in UTC. Re-sending a Request ID replaces its file. If the re-sent Request routes to a different Queue, its earlier file stays in the old Queue's folder; the replay tool clears the folders before each run.

```json
{
  "request_id": "msg-1042",
  "channel": "Email",
  "received_at": "2026-12-12T09:30:00.000Z",
  "message": "The dashboard will not load for me since this morning.",
  "classification": {
    "category": "Bug Report",
    "priority": "Medium",
    "confidence": 0.8,
    "votes": { "Incident/Outage": 1, "Bug Report": 4, "Billing Issue": 0, "Technical Question": 0, "Feature Request": 0, "Unclear": 0 },
    "rationale": "A single user reports that the dashboard fails to load."
  },
  "enrichment": {
    "core_issue": "The Customer's dashboard has not loaded since this morning.",
    "affected_area": "dashboard",
    "identifiers": [],
    "urgency": { "level": "none", "evidence": [] },
    "billing": { "charged": null, "agreed": null, "currency": null, "disputed_amount": null },
    "security_concern": { "suspected": false, "evidence": [] },
    "secondary_intents": []
  },
  "routing": { "proposed_queue": "Engineering", "queue": "Engineering", "escalated": false, "escalation_reasons": [] },
  "summary": "The Customer's dashboard has not loaded since this morning, and only they report it. Reproduce the dashboard load for their account and check this morning's errors.",
  "processed_at": "2026-12-12T09:30:05.480Z",
  "model": "openai/gpt-oss-120b",
  "workflow_version": "0.7.2"
}
```

The enrichment holds only what the message states; an absent fact is `null` or an empty list. Identifiers are typed `account`, `invoice`, `error_code` or `other`, and quoted exactly as written. Urgency is `none`, `soon` or `now`. Both Urgency and a suspected security concern carry the Customer's own words as evidence. The billing figures are filled in only when the Customer disputes a charge. Code, not the model, computes `disputed_amount`: the charged figure minus the agreed figure when that is positive, the charged figure when it is the only one given, and otherwise `null`. Amounts are compared at face value, whatever the currency. `secondary_intents` lists the other Categories the message contains, never the winning one, most serious first.

Each Escalation Reason is checked on its own. Every one that applies is listed in `escalation_reasons` with its `code` and a `detail` a reviewer can read without opening the message:

| Code | Applies when | The detail gives |
|---|---|---|
| `low_confidence` | Confidence is below 0.70 | the Vote count behind it |
| `incident_category` | the Category is Incident/Outage | the Category |
| `outage_phrase` | the message contains an outage phrase: outage, down for all users, down for everyone, service is down, site is down or system is down. Matching ignores case and line breaks, counts only whole words, and includes plurals ("outages", "systems are down"). | each phrase, as the message wrote it |
| `disputed_amount_over_limit` | the Disputed Amount is over 500; exactly 500 is not | the Disputed Amount and both billing figures |
| `security_concern` | the enrichment marks a suspected security concern | the Customer's words that raised it |
| `processing_failure` | a model call still failed after its retries | each failing step (Vote, Enrich or Summarize) and its error |

Any reason sends the record to `Escalation`, and it keeps its `proposed_queue` so a reviewer can forward it in one step. When every Vote is Unclear, `category` and `proposed_queue` are `null` and Confidence is 0. The Confidence threshold, the Disputed Amount limit and the outage phrases are set in the workflow's Config node.

The `summary` is written after routing by one call that is given only the Triage Record and told to use only its facts. The model writes one sentence on what is wrong, with the key Identifiers, and one on a suggested next step; code joins them. An escalated record's Summary opens with a third sentence on why a human is needed. If the model leaves that sentence out, code writes one that names the Escalation Reasons in plain words. The Summary's temperature is set in the Config node.

### When a model call fails

Every model call (each Vote, Enrich and Summarize) has a 60-second timeout and up to 3 attempts. The **Check … Response** node after each call applies the retry policy set in the Config node:
- a 429 or a 5xx waits as long as Groq's `retry-after` header asks, rounded up to whole seconds. A wait longer than 60 seconds, such as for a daily limit, would hold the webhook open, so the call fails at once instead.
- a 429 or a 5xx without `retry-after`, a timeout, or a dropped connection waits 5 seconds.
- any other error, such as 400 or 401, is not retried: the same request would fail the same way.

n8n's own Retry On Fail cannot do this: it ignores `retry-after` and waits at most 5 seconds. The Votes run one after another, so each Vote is retried on its own. An answer that is not JSON, such as one cut short, or that breaks its schema, such as one missing a field, also counts as a failure, but it is not retried.

A call that still fails does not stop Triage. The webhook answers 200 with a Triage Record that:
- keeps everything computed so far. A failed Vote leaves `category`, `priority`, `confidence` and `rationale` `null`, and `votes` counts only the Votes that came back. A failed Vote never counts as Unclear. A failed Enrich call leaves every `enrichment` field `null`, so the Disputed Amount and security checks are skipped.
- lists `processing_failure`, alongside any other reason that still applied, with a detail such as `1 of 5 Votes failed: HTTP 500 Internal Server Error.`
- has a fixed Summary asking for manual triage. Summarize is not called after an earlier failure.
- lands in `Escalation`, keeping its `proposed_queue` when there is one.

In the worst case, every call runs out all 3 attempts, each taking its full 60 seconds, with two 60-second waits between them: about 5 minutes a call. The calls run one after another, and Summarize is skipped after a failure, so the six other calls keep the webhook open for about 30 minutes, longer than any caller waits. When every call simply times out, the waits are 5 seconds and the total is about 19 minutes. Production would acknowledge the Request first and run Triage from a durable job queue; that is out of scope for this version.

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

**500** only when the Triage Record could not be saved, so the Channel retries. n8n answers `{"message":"Error in workflow"}`.

## Repository layout

| Path | What it holds |
|---|---|
| `compose.yaml` | n8n, pinned to 2.50.9 |
| `workflows/arcvault-triage.json` | The workflow export, and the source of truth for the workflow |
| `scripts/setup.mjs` | The setup command |
| `scripts/replay.mjs` | The replay tool and its test set |
| `tests/` | Unit tests of the decision rules |
| `docs/architecture.md`, `docs/prompts.md` | The architecture write-up and the prompt documentation |
| `docs/adr/` | The design decisions |
| `docs/screenshots/` | The canvas, executions and key node outputs |
| `records/` | The only folder the workflow may write to: one folder per Queue, and the replay tool's combined file |
| `.env.example` | The environment variables, without values |
| `.env`, `.n8n/` | Secrets and n8n's data. Both are local and gitignored. |
