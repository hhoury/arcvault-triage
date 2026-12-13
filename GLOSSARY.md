# ArcVault Request Triage

How ArcVault turns unstructured inbound customer **Requests** into **Triage Records**. Each record is classified, enriched and routed to the right team's **Queue**. When the automation is unsure or the stakes are high, the record is escalated to a human instead.

## Language

### Intake

**Customer**:
An organization that uses ArcVault and sends it **Requests**.
_Avoid_: client

**Request**:
One inbound communication from a **Customer**: its raw, unstructured text plus the **Channel** it arrived on.
_Avoid_: ticket, case, inquiry

**Request ID**:
The identifier a **Channel** gives a **Request**. A **Request** re-sent with the same **Request ID** is the same **Request**, so its new **Triage Record** replaces the earlier one.

**Channel**:
How a **Request** reached ArcVault: Email, Web Form, or Support Portal.
_Avoid_: source

### Triage

**Triage**:
The end-to-end handling of a **Request**: classifying it, enriching it, routing it to a **Queue**, and **Escalating** it when warranted. Not to be confused with the triage labels on this repo's development issues.
_Avoid_: sorting

**Triage Record**:
The structured outcome of **Triage** for one **Request**; every **Request** yields exactly one.
_Avoid_: ticket, result, output

**Category**:
The single primary kind of a **Request**: one of the five below. When a **Request** mixes several kinds, its **Category** is the most serious one, in the order listed, and the others are recorded as **Secondary Intents**.
_Avoid_: type, label

**Secondary Intent**:
A further kind of **Request** found in the same text besides its **Category**. It is noted on the **Triage Record**, never split into a record of its own.

**Priority**:
How soon ArcVault should act on a **Request**, judged from its impact, **Urgency**, and **Category**. High: someone can't use ArcVault right now, several users are affected, or a security breach is suspected. Medium: something is broken or wrong but work continues, money is in dispute, or a deadline is near. Low: questions, ideas and feedback, with nothing broken.

**Urgency**:
How time-sensitive the **Customer** says a **Request** is, backed by evidence quoted from its text. It is one of: none (no time pressure expressed), soon (a deadline, or a request for prompt handling), or now (action needed immediately). Distinct from **Priority**: a feature idea marked "URGENT!" has **Urgency** now but Low **Priority**.

**Core Issue**:
A **Request**'s problem or ask, restated in one sentence.

**Affected Area**:
The part of ArcVault a **Request** concerns, such as login, the dashboard, or invoicing.

**Identifier**:
A reference quoted in a **Request** that lets a team find what it concerns: an account, an invoice, an error code, or another reference ID.

**Vote**:
One independent classification of a **Request**. It names a **Category**, or abstains as **Unclear**.

**Unclear**:
A **Vote**'s verdict that a **Request** is too vague to place in any **Category**. A **Request** that every **Vote** finds Unclear has no **Category**.

**Confidence**:
The share of a **Request**'s **Votes** that chose its winning **Category**. **Unclear** **Votes** count against it.

### Categories

Listed from most to least serious.

**Incident/Outage**:
ArcVault, or part of it, is down or badly degraded right now for more than one user, or a security breach is suspected.
_Avoid_: incident (alone), outage (alone)

**Bug Report**:
Something behaves incorrectly, or fails for a single user, while ArcVault is otherwise up.

**Billing Issue**:
A question or dispute about charges, invoices, payments, refunds, or plan pricing.

**Technical Question**:
How to use, configure, or integrate ArcVault, or whether it can do something.

**Feature Request**:
A request to add or change a capability in ArcVault.

### Routing

**Queue**:
A destination owned by one team, where **Triage Records** land for action: Engineering, Product, Billing, Support, or the **Escalation Queue**.
_Avoid_: bucket, inbox, destination

**Proposed Queue**:
The team **Queue** that a **Triage Record**'s **Category** maps to. The record lands there unless it is **Escalated**.
_Avoid_: standard destination, default queue

**Escalation**:
Diverting a **Triage Record** from its **Proposed Queue** to the **Escalation Queue** for human review, along with every **Escalation Reason** that applied.
_Avoid_: handoff

**Escalation Queue**:
The single **Queue** where humans review **Triage Records** that are uncertain or high-risk.
_Avoid_: review queue, manual triage queue

**Escalation Reason**:
One condition that triggers **Escalation**: low **Confidence**, the **Incident/Outage** **Category**, an outage phrase in the text, a large **Disputed Amount**, a suspected security concern, or a processing failure.

**Disputed Amount**:
The money a **Customer** says they were wrongly charged: the charged amount minus the agreed amount, or the charged amount itself when it is the only figure given. A charge at or below the agreed amount disputes nothing. Amounts are compared at face value, whatever the currency.
_Avoid_: billing error amount, invoice amount

**Summary**:
A 2–3 sentence account of a **Request**, written for the team that receives its **Triage Record**.
_Avoid_: description, notes
