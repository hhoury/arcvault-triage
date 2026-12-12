# Confidence comes from self-consistency, with abstention

The brief requires a Confidence score, with escalation below 70%. Self-reported model confidence is overconfident, typically 80–95%, and Groq exposes no logprobs. So we classify each Request five times at temperature 0.7, and Confidence is the share of votes that chose the winning Category. Each vote may answer "Unclear", and those votes count against Confidence. Without that option, a model can pick the same catch-all label five times on a vague message: stable, but a guess. The cost is five short classification calls per Request instead of one.

## Considered Options

- **Self-reported confidence**: one call, but uncalibrated. The 70% threshold would almost never fire.
- **Token logprobs**: principled and needs only one call, but no Groq model supports them.

## Consequences

- Confidence takes discrete values (0, 0.2, …, 1.0). "Below 70%" means three or fewer of the five votes agree.
- Ties between Categories go to the more serious Category.
- If every vote answers "Unclear", the record has no Category and goes straight to the Escalation Queue.
