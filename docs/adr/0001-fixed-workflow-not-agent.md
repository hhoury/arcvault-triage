# Triage is a fixed workflow, not an agent

The brief asks for an "agentic workflow". That invites an n8n AI Agent node that decides routing by calling tools. We built a fixed pipeline instead. The LLM only makes judgments (classify, enrich, summarize), and deterministic rules route and escalate based on its structured output. The steps are known in advance, and every routing decision must be explainable and repeatable. An agent choosing its own path would make "why did this land in Billing?" unanswerable. It would also let text injected into a Request steer real actions. This follows the workflow-versus-agent distinction in Anthropic's *Building effective agents*, whose "routing" pattern describes this exact use case.

## Considered Options

- **AI Agent node with `route` and `escalate` tools**: rejected. Routing becomes non-deterministic and hard to audit, and a Request's text can influence which tool gets called.
