# Verified Self-Improvement

**Status:** Architecture and policy foundation; autonomous patch generation and application are not yet implemented.

## Objective

Project Freedom should continually improve its reasoning, planning, coding, capability selection, memory retrieval, runtime efficiency, and user experience. It should identify shortcomings, form hypotheses, make changes, and learn from measured results without depending on an outside AI provider.

Self-improvement is a first-party Project Freedom capability. It must be able to use its own local models, repository, evaluation sets, test harnesses, and execution resources. Optional external collaborators may critique a proposal, but the improvement loop must remain functional without them.

## Closed-loop improvement cycle

1. **Observe:** collect user-approved, privacy-filtered failures, corrections, latency/resource measurements, and task outcomes. Do not silently upload prompts, files, code, or telemetry.
2. **Diagnose:** reproduce a failure locally and identify whether the cause is planning, model limitations, retrieval, tool behavior, runtime performance, or a product defect.
3. **Propose:** create a narrow change with a stated hypothesis, affected files, expected benefit, risks, and rollback plan.
4. **Verify:** run relevant unit, integration, security, privacy, offline, compatibility, and resource tests. Compare a versioned benchmark against the current baseline.
5. **Review:** record the diff, evidence, test logs, benchmark comparison, and dependency/license changes. A separate review gate evaluates the proposal.
6. **Apply:** only an authorized update mechanism may write the approved patch. Preserve the previous known-good version and support rollback.
7. **Learn:** retain the result and measurements so future proposals can build on verified outcomes rather than untested assumptions.

## Autonomy boundaries

The improvement engine may autonomously inspect its own source, analyze test failures, generate patches in an isolated worktree, run bounded tests, compare results, and prepare a reviewable change.

The engine must not be able to rewrite or disable its own permission checks, security boundaries, audit records, signing keys, release controls, or this policy. Those controls must be enforced outside the self-modification process. It must not silently change dependencies, install packages, access arbitrary files, execute unrestricted shell commands, publish code, merge changes, deploy services, spend money, or transmit private data.

Passing tests makes a proposal eligible for review; it does not authorize applying, merging, signing, or deploying it. A proposal that fails verification must be rejected or revised. A change that passes tests but degrades a quality, privacy, security, compatibility, or resource metric must not be promoted.

## Evaluation

Use versioned task suites covering:
- reasoning and instruction following;
- multi-step planning and recovery from failed steps;
- coding correctness and repository-level changes;
- tool selection and capability completion;
- memory retrieval accuracy and provenance;
- image, audio, video, and document tasks as those local capabilities are implemented;
- offline operation, privacy, security, latency, memory, battery, and thermal behavior.

Report both gains and regressions. Do not optimize a single score at the expense of reliability, safety, privacy, or resource use. Model updates require provenance, license review, compatibility checks, and reproducible benchmarks.

## First implementation slice

`core/self-improvement-policy.js` provides a deterministic, provider-independent proposal gate. It rejects unsafe paths, protected controls, oversized patches, missing evidence, failed tests, and benchmark regressions. It only marks a proposal eligible for review and always returns `applyAuthorized: false`.

This is intentionally not a self-editing agent. The next stages are a local benchmark runner, isolated patch workspace, reproducible test/evaluation reports, review UI, and rollback-capable authorized patch applier. Each stage must be independently tested before enabling the next.

## Acceptance criteria

- The full improvement loop can run with all hosted AI adapters disabled and network access blocked.
- Every proposal is tied to a reproducible failure or measurable improvement opportunity.
- No change is promoted without passing required tests and non-regression benchmarks.
- Security, permissions, signing, and release controls cannot be modified by the improvement engine.
- Patches are isolated, auditable, bounded, reviewable, and reversible.
- The system can explain what changed, why it changed, what evidence supports it, and what remains uncertain.
- The system reports when it cannot improve itself because of model, hardware, or permission limits instead of claiming success.
