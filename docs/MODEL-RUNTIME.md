# Model runtime

Project Freedom selects inference adapters through a provider-neutral registry.

## Explicit execution selection

Model resolution defaults to Project Freedom's local execution adapters only. A user-hosted runtime (for example, a local model server running on hardware the user controls) must be explicitly included in `preferredExecution`; it is not a silent fallback when the local runtime is unavailable. Hosted adapters remain excluded unless `allowHosted: true` is explicitly supplied.

Independence mode is stricter: only adapters marked `owner: "project-freedom"` with `execution: "local"` are eligible. The current OpenAI-compatible loopback adapter is an optional user-hosted development bridge, not the independent first-party inference engine.

Generation accepts an optional `AbortSignal`, a bounded timeout (1–600,000 ms; default 120 seconds), and an output-token budget (1–8,192; default 2,048). The loopback OpenAI-compatible adapter forwards this as `max_tokens` and validates the same limit when called directly. Adapters receive the runtime-owned signal and are expected to stop work when it aborts. Prompt and returned text sizes are bounded to one million characters. Adapter errors are propagated; no alternate provider is silently selected.

The desktop HTTP host links request lifetime to execution lifetime: disconnecting a chat or task client aborts the corresponding model or orchestration signal. The host removes the disconnect listeners when the request finishes and avoids attempting to write a response to an already-closed connection.


Adapter readiness checks are bounded to 10 seconds by default (configurable from 1 to 60 seconds). A stalled adapter is marked unavailable and reported in diagnostics; it cannot hold model selection indefinitely.
