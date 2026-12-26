# Development learning records

Project Freedom records measurable development outcomes as structured metadata:
- Task category, patch SHA-256 fingerprint, changed-file count.
- Passing and failing test counts.
- Optional normalized baseline/candidate benchmark scores.
- Outcome and a fixed reason code.
- Versioned timestamp and a SHA-256 hash chain.

The isolated patch workspace exposes a canonical fingerprint over sorted changed paths, line counts, and before/after content hashes. A development cycle must include that fingerprint and a supported task category before policy review. The workspace and policy also protect the learning-store implementation and its tests from autonomous edits. The runtime appends structured records for successful reviewable proposals, rejected candidates, cancelled cycles, and earlier-stage failures. A missing patch is represented by a null fingerprint; unknown test counts are null rather than invented. No task text, prompts, source contents, or diffs are stored. The runtime returns only the record ID and chain hash. If persistence fails for a reviewable proposal, the cycle is blocked rather than presenting an unrecorded proposal.

Raw prompts, source contents, diffs, credentials, and free-form notes are not accepted. Records are append-only through this API; each append verifies the existing chain and fsyncs the new record. Tampering or malformed history fails closed.

This creates an auditable evidence history. It does not train model weights or automatically make the model more intelligent. Later learning systems may use these metrics and outcomes to select evaluations or training examples, subject to separate privacy and data-governance rules.
