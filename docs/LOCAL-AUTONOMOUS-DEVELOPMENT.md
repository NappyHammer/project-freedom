# Local autonomous development

## Current runtime integration

The desktop runtime now exposes a permission-gated development workflow when an explicit `projectDirectory` is configured:

| Capability | Purpose | Required permission |
|---|---|---|
| `development.project.inspect` | Bounded, read-only project inventory | `development.inspect` |
| `development.patch.workspace` | Create and edit a disposable patch workspace | `development.patch` |
| `development.workspace.verify` | Run the fixed JavaScript test profile through an injected OS sandbox | `development.verify` |
| `development.improvement.cycle` | Inspect, diagnose, propose, verify, and measure one improvement | `development.cycle` |

Permissions are granted by the owning runtime. A task request cannot grant itself permissions.

## Improvement-cycle contract

The cycle requires five trusted stage adapters: `inspect`, `diagnose`, `propose`, `verify`, and `measure`. They are injected by the host runtime, not supplied by model-generated task input. The verification stage receives the configured sandbox adapter.

The deterministic improvement policy requires:
- Reproducible evidence and a specific objective.
- A bounded list of safe repository-relative changed paths.
- No protected security, workflow, dependency, credential, or signing paths.
- Passing verification results.
- A measured candidate metric no worse than its baseline.

A successful cycle returns a **reviewable proposal** with `applyAuthorized: false`. A blocked stage or rejected policy returns a blocked result. This controller does not write into the selected project, apply patches, merge pull requests, or deploy.

## Sandbox boundary

Workspace verification uses a fixed Node test command. The runner supplies no environment variables, disables network access, restricts writable paths to the disposable workspace, bounds output and execution time, and refuses to execute when no supported sandbox adapter is configured. It never falls back to running candidate code directly on the host.

The runtime currently defines the sandbox adapter contract but does not bundle a production OS-level sandbox implementation. The cycle is unavailable until the host supplies a trusted adapter and all five stage implementations.

## Remaining work before autonomous self-development is operational

1. Implement and test supported OS sandbox adapters for the desktop platforms; fail closed when unavailable.
2. Connect the stage adapters to a first-party local model runtime, with no mandatory hosted model or provider fallback.
3. Make inspection, proposed diffs, test evidence, and measurements auditable and persistent.
4. Connect the proposal to the isolated patch workspace and independent verification pipeline.
5. Add a review and authorization boundary before any patch is copied into a working branch. Merging and deployment remain separate actions.
6. Run end-to-end tests using a harmless documentation-only improvement and verify that a failed stage blocks the proposal.

This is an integration foundation, not a claim that Project Freedom can already develop itself unattended.
