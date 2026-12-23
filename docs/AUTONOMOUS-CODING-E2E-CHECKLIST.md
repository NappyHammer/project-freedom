# Autonomous coding end-to-end verification

## Purpose

Verify the complete Project Freedom model-to-code workflow using a real authenticated app session. Passing unit tests or a successful GitHub Actions run without a submitted app candidate does not prove the end-to-end workflow.

This procedure uses a harmless documentation-only candidate. It must not modify authentication, authorization, credentials, safety policy, billing, Worker routing, CI, deployment, or production behavior.

## Preconditions

- Open the deployed Project Freedom PWA and sign in through the configured Cloudflare Access identity flow.
- Confirm the cloud agent is reachable and that the account has available free inference quota.
- Confirm the repository's `code-patch-queue.yml` workflow is enabled.
- Confirm the Worker environment has the required OIDC issuer, audience, repository, workflow, and ref configuration.
- Do not paste API keys, access tokens, passwords, or other secrets into the chat or candidate.
- Use a non-production test account and do not enable paid inference or paid services for this test.

If any precondition is not met, record the blocker and stop. Do not work around missing authentication or permissions by weakening controls.

## Test procedure

1. In the authenticated cloud-agent chat, submit this request:

   > Inspect the Project Freedom repository and its autonomous coding documentation. Propose one small documentation-only improvement to clarify the manual end-to-end verification procedure. Read only allowlisted files. Generate a bounded unified diff for a file under docs/ and submit it as a code candidate for isolated validation. Do not change application code, security controls, CI, deployment, or production configuration.

2. Open the **Code Candidates** panel and refresh it.
3. Confirm a candidate appears with a title, summary, changed path under `docs/`, and an initial queued/awaiting-validation status.
4. Wait for the scheduled runner or use the repository's existing manual workflow-dispatch control in GitHub Actions. Do not edit workflow permissions or create a shared bearer token.
5. Open the linked workflow run and verify these stages:
   - OIDC-authenticated claim obtains exactly one candidate.
   - The runner checks out `main` without persisting checkout credentials.
   - The patch passes the independent path and diff validator.
   - `git apply --check` succeeds and the patch is applied only in the disposable runner.
   - `npm test` succeeds.
   - The Cloudflare Worker dry-run succeeds without deploying.
   - A pull request is opened only after all validation stages pass.
   - The status-report stage updates the private candidate record.
6. Return to the app, refresh **Code Candidates**, and verify that the candidate shows `pull_request_opened`, a valid Project Freedom pull-request URL, and the workflow-run URL.
7. Open the pull request and independently inspect the complete diff and CI checks. Do not merge it as part of this verification.

## Expected success evidence

Record the following non-secret evidence:

- Test date and approximate time.
- App/PWA version or deployed commit, if visible.
- Candidate title and candidate identifier (do not copy lease tokens).
- Candidate changed paths.
- GitHub Actions run URL and final conclusion.
- Pull-request URL and final check status.
- Final status displayed in the app.
- Any discrepancy between the workflow result and the app's displayed status.

A successful run requires both a passing isolated workflow and the corresponding successful status visible in the authenticated app. A PR alone is insufficient if the status callback failed; a passing workflow alone is insufficient if the app never submitted or displayed the candidate.

## Failure diagnosis

| Observation | Likely area to investigate |
|---|---|
| Cloud agent cannot inspect repository files | Authentication, source allowlist, repository read access, or model quota |
| Candidate is not visible in the app | Candidate submission response, per-user Durable Object storage, or app refresh |
| Candidate is visible but not claimed | Scheduled workflow, workflow enablement, OIDC issuer/audience/ref/workflow binding, or Worker queue configuration |
| Claim fails with an authorization error | Compare the actual GitHub OIDC claims with the Worker's pinned repository, workflow, ref, and audience configuration; do not broaden trust as a workaround |
| Patch validation fails | Inspect the validator's rejection reason and confirm the diff is bounded and limited to allowed documentation/test paths |
| Tests or Worker dry-run fail | Preserve the failed run URL and logs; fix the candidate on a new attempt rather than bypassing checks |
| PR opens but app status does not update | Inspect the report-status job, OIDC completion authorization, candidate lease validity, and Worker status transition |
| Candidate remains leased | Check the lease expiry and retry behavior; do not manually alter queue state without an audited recovery path |

## Security and release boundaries

- The model must never receive GitHub write tokens, Cloudflare secrets, or provider credentials.
- The runner must continue to validate candidate paths independently of model claims.
- Candidate code runs only in a disposable isolated workspace.
- Failed checks block PR creation.
- A passing candidate creates a reviewable PR only; it does not merge or deploy.
- Authentication, authorization, secrets, safety policy, billing, Worker routing, CI, deployment, and production behavior remain outside model-authored changes.
- Any live infrastructure or account configuration change requires separate authorization and review.

## Completion checklist

- [ ] Authenticated app session submitted a candidate.
- [ ] Candidate appeared in the correct user's Code Candidates panel.
- [ ] OIDC runner claimed the candidate.
- [ ] Independent patch validation passed.
- [ ] Full regression suite passed.
- [ ] Worker dry-run passed without deployment.
- [ ] Reviewable PR was created.
- [ ] Status callback completed successfully.
- [ ] App displayed the final status and matching PR/workflow links.
- [ ] PR diff and checks were independently reviewed.

## Verified repository evidence (2026-12-23)

The following infrastructure checks have been observed in GitHub Actions:

- The documentation PR containing this checklist passed the `Test Project Freedom` workflow (run [51403992808](https://github.com/NappyHammer/project-freedom/actions/runs/51403992808)).
- The queued code-candidate runner was triggered by a push and its OIDC claim job completed successfully (run [51402075343](https://github.com/NappyHammer/project-freedom/actions/runs/51402075343)). The claim returned no candidate; validation, PR creation, and status reporting were therefore skipped.
- This confirms the runner's empty-queue OIDC claim path only. It does **not** prove that a real authenticated app candidate can traverse validation, PR creation, and the in-app status callback.

The remaining acceptance test still requires a candidate submitted from an authenticated Project Freedom app session.
