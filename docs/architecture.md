# Architecture

ArcVault Request Triage turns each customer Request into one Triage Record: classified, enriched, routed to a Queue, and escalated to a human when the automation is unsure or the stakes are high. `GLOSSARY.md` defines the terms. ADR 0001 explains why Triage is a fixed workflow rather than an agent, and ADR 0002 why Confidence comes from five Votes.

## 1. System design

One n8n workflow runs Triage while the webhook call waits ([canvas](screenshots/canvas.png)):

1. **Receive Request** takes the POST. **Config** holds every policy setting, the retry policy included. Each model call has a 60-second timeout, and the **Check … Response** node after it decides whether to retry, waiting as long as Groq's `retry-after` asks, up to 60 seconds. **Validate Request** answers **400** with every invalid field, before any model call.
2. **Prompts** holds the three prompts and their strict JSON schemas in one place (`docs/prompts.md` quotes them).
3. **Classify (Vote)** runs five times, one Vote after another. **Enrich** extracts the facts in one call.
4. **Decide Route**, plain JavaScript, tallies the Votes, computes the Disputed Amount, checks every Escalation Reason and picks the Queue. The model makes judgments; code makes decisions.
5. **Summarize** writes the Summary for whoever receives the record.
6. **Save Record** writes the record to its Queue's folder, and the webhook answers **200** with it.

**Model choice.** Every call uses `openai/gpt-oss-120b` on Groq: free for a reviewer to run, fast, and able to enforce a strict JSON schema, which limits every answer to its defined fields. `reasoning_effort: low` keeps reasoning tokens small. n8n's Groq node supports neither setting, so the calls are HTTP Request nodes against Groq's OpenAI-compatible API. No Groq model returns logprobs, and self-reported confidence is uncalibrated, so Confidence comes from agreement among Votes.

**Where state lives.** The committed workflow export is the single source of truth for the workflow, prompts and rules; setup imports and publishes it. Each Triage Record is one JSON file, `records/<Queue>/<request_id>.json`, in the only folder n8n may write to; the file name makes a re-sent Request ID replace its record. The Groq key lives in n8n's encrypted credential store and the gitignored `.env`; the export names the credential only. n8n's own database, with the execution history, is the gitignored `.n8n/`. Nothing else holds state.

## 2. Routing logic

- **Category.** Each Vote, at temperature 0.7, returns a Category or Unclear, a Priority and a rationale. The most-voted Category wins; a tie goes to the more serious one, in the order Incident/Outage, Bug Report, Billing Issue, Technical Question, Feature Request. Confidence is the winner's share of all five Votes, so Unclear Votes lower it. If every Vote is Unclear, there is no Category.
- **Priority** is the majority among the winner's Votes, or among all Votes when there is no Category; a tie goes to the higher Priority.
- **Proposed Queue**, from one fixed map: Incident/Outage and Bug Report → Engineering, Feature Request → Product, Billing Issue → Billing, Technical Question → Support.
- **Mixed Requests** take their most serious Category; the others become Secondary Intents.

## 3. Escalation logic

Every Escalation Reason is checked independently, and each one that applies is listed with a code and a plain-language detail:

| Code | Fires when |
|---|---|
| `low_confidence` | three or fewer of the five Votes agree (Confidence below 0.70) |
| `incident_category` | the Category is Incident/Outage |
| `outage_phrase` | the message contains an outage phrase, so a classifier miss cannot bury an Incident/Outage |
| `disputed_amount_over_limit` | the Disputed Amount, computed by code from the extracted figures, is over 500 |
| `security_concern` | Enrich marks a suspected security concern; the detail quotes the Customer's evidence |
| `processing_failure` | a model call failed for good: after 3 attempts, or at once when a retry cannot help (a 4xx other than 429, or a `retry-after` over 60 seconds) |

Any reason sends the record to the Escalation Queue. It keeps its Proposed Queue, so the reviewer can forward it in one step, and its Summary opens with why a human is needed. A failed call never stops Triage: the record keeps what was computed, with `null` for the rest, and is escalated ([execution](screenshots/execution-processing-failure.png), [record](screenshots/node-decide-route-processing-failure.png)).

Request text reaches the model inside `<request>` tags, as evidence and never as instructions, with every `<` escaped so the text cannot close them. Strict schemas bound every answer, code checks each answer against its schema, and routing is code, so an injected instruction can skew one judgment at most, which the Escalation Reasons still check.

## 4. Production scale

**Reliability:**
- Acknowledge each Request at once and run Triage from a durable queue. Today the webhook waits for the whole Triage: up to about 30 minutes in the worst case.
- Signed webhooks and per-Channel rate limits, replacing today's localhost-only binding.
- A dead-letter path for Requests whose model calls keep failing.
- A database upsert by Request ID instead of files, and the Request ID as the correlation ID in every log line and model call.

**Cost:** by our estimate, not yet measured, one Request uses about 6K tokens over 7 calls: under half a cent even at the developer plan's output price. The Votes use about 70% of them, so:
- a Vote cascade: one Vote first, and four more only when it is Unclear or the Request looks high-risk
- a smaller Vote model, such as `gpt-oss-20b`

**Latency:** the cascade cuts a clear Request from seven calls to three. Behind a queue, the Votes can also run in parallel.

**Quality:** metrics on escalation rate per reason and on Confidence, with drift alerts, and Confidence calibrated against reviewers' corrections.

## 5. Phase 2

- Split the Escalation Queue into uncertain and urgent, and page on-call for Incident/Outage records.
- Sub-route by Affected Area, such as login to the identity team.
- Answer Technical Questions from the knowledge base, for a human to approve.
- Feed human corrections back into the test set as regression cases.
- Split mixed Requests into one Triage Record per intent.

## 6. Known limitations

- Confidence measures stability, not correctness. Unclear Votes reduce this weakness but do not remove it.
- A re-sent Request that routes to a different Queue leaves its earlier file in the old folder. The replay tool clears the folders first; production would upsert.
- Request IDs that differ only by case share one file on Windows and macOS.
- Disputed Amounts are compared at face value, whatever the currency.
- Enrich is not deterministic, even at temperature 0, and the replay does not assert Identifiers. In five calls with each prompt version, `sample-01`'s "403 error" became an `error_code` Identifier in two with the 0.7.0 prompt and one with 0.7.1, so the committed record lists only the account. The same variance decides whether `edge-09` records its currency. Extracting codes with a pattern before the call would make them reliable.
- Priority is the Votes' judgment, not a rule, so the replay reports it without asserting it. In the final run, the Votes' majority gave `sample-01` (a user locked out by a 403) Medium, although the prompt's rubric says High when "someone can't use ArcVault right now". The Votes appear to read one locked-out user as "work continues". Few-shot examples, or a code rule that raises Priority for a login failure, would close this gap.
- Outage phrases match whole words only: "the website is down" does not match "site is down".
- A failed Vote voids the classification, so the reviewer picks the team.
- The Votes run one after another, so each can be retried on its own. That adds about four Vote latencies to every Request, a few seconds on Groq.
- n8n 2.50.9 warns that its internal task runner mode is deprecated. It works on this pinned version; recheck it before any upgrade.
- The webhook has no authentication, and listens on localhost only.
