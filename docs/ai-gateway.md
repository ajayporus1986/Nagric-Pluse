# AI gateway

Every AI call in Nagrik Pulse goes through one module (`ai`), so a district,
state or the nation can choose a large language model (LLM), a small model
(SLM) or a speech model (ASR) **per AI feature and per area**, and switch any
of them off, without code changes.

## AI features

| Code | Module | Input | Model classes |
| --- | --- | --- | --- |
| `case.summarise` | case | a complaint's already-scrubbed summary | LLM, SLM |
| `intake.classify` | intake | text | LLM, SLM |
| `citizen.translate` | citizen | text + target language | LLM, SLM |
| `dashboard.narrate` | accountability | rows of `label, open, overdue` | LLM, SLM |
| `voice.transcribe` | intake | a voice note (raw audio body) | ASR |

Callers never send free-form prompts: each feature has fixed instructions, so a
model cannot be turned into a general chatbot.

## Choosing models (all by quorum change request)

1. **Register a model** at the national node: `AI_PROVIDER_SET` with `code`,
   `name`, `modelClass` (LLM/SLM/ASR), `protocol` (`OPENAI_COMPATIBLE` or
   `LOCAL_RULES`), `endpoint` (https only), `model`, `hostedInIndia`, `keyEnv`
   (the name of an `AI_KEY_*` environment variable; the key itself is never
   stored) and `enabled`.
2. **Bind it to a feature** at any area: `AI_BINDING_SET` with `feature`,
   `providerCode` (or `null` to switch the feature off there), an optional
   `fallbackCode` and `maxOutputTokens`. The nearest binding up the area tree
   applies, so a state can set a default and a district can override it.
3. **Allow the host** on the server: add it to `AI_ALLOWED_HOSTS`
   (comma-separated). A model whose host is not allowed is never called; the
   fallback is used instead.

`local_rules` is built in: simple rules that run inside the platform and send
nothing anywhere. It can classify, summarise and narrate dashboards, and
refuses translation and transcription honestly (`NP-AI-0004`).

`OPENAI_COMPATIBLE` covers vLLM, Ollama, llama.cpp server and most hosted model
APIs (`/chat/completions`, `/audio/transcriptions`).

## Safeguards

- Phone, Aadhaar, PAN and e-mail are removed before anything is sent; complaints
  go only as their scrubbed summary, never with names or contact details.
- `ai.invocations` logs who, which feature, which model, sizes, latency and
  outcome, with **no prompt or answer text**; every call is also in the audit ledger.
- Answers are returned with `suggestion: true` and shown as "AI suggestion": a
  person decides.
- The `ai` module can be switched off per area or stopped everywhere with a kill switch.
- 60 calls per user per minute.

## API

`GET /api/v1/ai/features?nodeId=`, `GET /api/v1/ai/providers?nodeId=`,
`GET /api/v1/ai/bindings?nodeId=`, `GET /api/v1/ai/usage?nodeId=&days=`,
`POST /api/v1/ai/invoke`, `POST /api/v1/ai/transcribe?nodeId=`.
The full API, every route with its access rule, is at `GET /api/v1/openapi.json`.
