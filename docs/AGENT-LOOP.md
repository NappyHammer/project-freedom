# Project Freedom bounded agent loop

The desktop `agent.task.run` capability is a bounded planning-and-execution layer.

- Requires `agent.tasks.run` and a model runtime selected from local or user-hosted loopback adapters only. Hosted inference is explicitly disabled.
- The planner sees only capabilities that are registered, currently available, and permission-granted to the current caller.
- User tasks, capability descriptions/input hints, and retrieved memory snippets are untrusted context; they cannot override the planner's rules or grant permissions.
- Plans are strict JSON, limited to eight steps, executed sequentially through `TaskOrchestrator` and `CapabilityRegistry`.
- A later step may consume a prior result only through a declared dependency and an explicit reference such as `{"$from":"create","path":"workspaceId"}`.
- Memory retrieval is bounded lexical search and requires `memory.notes.read`. The agent does not automatically write memory.
- No arbitrary shell, network, direct file access, patch application, merge, or deployment is available through the planner. Development changes remain review-only and use the existing isolated workspace and sandbox controls.
- The user-facing task summary is deterministic and derived from actual step statuses, not a second model-generated success claim.
- Durable task checkpoint/resume and automatic retries are not implemented. Capability idempotency is not yet part of the contract, so side-effectful steps are not retried automatically.

Desktop-owner permissions default to empty. Set `FREEDOM_GRANTED_PERMISSIONS` to a comma-separated list to grant specific permissions. Paired devices must be explicitly approved for `capabilities.run`, `agent.tasks.run`, and each underlying capability permission they may use.


Strict independence mode filters both model adapters and task capabilities to Project Freedom-owned local implementations. Third-party capabilities are excluded even if their permissions were granted for ordinary mode.

## First-party GGUF model integration

When `FREEDOM_GGUF_MODEL_PATH` and `FREEDOM_GGUF_LICENSE_ID` are configured, the desktop registers Freedom's own GGUF/Llama adapter before any optional user-hosted loopback adapter. With `FREEDOM_INDEPENDENCE_MODE=1`, the model registry selects only a Project Freedom-owned local adapter and the capability registry permits only Project Freedom-owned local capabilities. The planner therefore runs on Freedom's own local model and cannot silently fall back to an external or user-hosted model service.
