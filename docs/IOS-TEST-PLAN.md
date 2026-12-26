# iPhone test plan

This is a manual test checklist for the current draft branch. It is not evidence that the app has already passed on a physical iPhone.

## Before testing

- Use iOS 26 or later and the latest Safari.
- Open the published Project Freedom page in Safari, not an embedded in-app browser. The published app is available at https://nappyhammer.github.io/project-freedom/.
- Use Wi-Fi and keep the page in the foreground during the first model download.
- Confirm that Safari has enough free device storage. The default SmolLM2 360M model has a catalogued GPU-memory requirement of about 376 MB; Qwen2.5 0.5B is about 945 MB. These are model estimates, not guarantees of iPhone compatibility.

## Native SwiftUI app (draft; physical-device validation pending)

The native app is developed separately from the Safari/PWA checklist below. It opens directly into a conversation-first chat screen. Use the top-right app menu to open Explore or Settings; use the top-left conversation-history menu to create or switch chats. Explore contains Calendar & Reminders, Image generation, Background tasks, Approvals, Connected agent, and Connectors. It includes Apple sign-in and cloud chat/history as optional connected features, a QR-paired local desktop chat path that requires no hosted AI account, and an optional PocketPal adapter. The unsigned simulator build and a signed physical-device install are separate gates.

### Before installing

- Confirm Firebase Authentication has the Apple provider enabled and the Apple Developer app identifier `com.projectfreedom.ios` has the Sign in with Apple capability.
- Set `FIREBASE_API_KEY` and `FREEDOM_API_BASE_URL` in the native Xcode build configuration. Configure the Worker `FIREBASE_PROJECT_ID` and `FIREBASE_ALLOWED_EMAILS` for the Firebase project and the email claim issued for the Apple-linked account.
- If Apple private relay is selected, allowlist the exact relay address in the Worker configuration.
- Generate the Xcode project from `ios/project.yml`, sign it with the correct Apple Developer team, and install on a physical iPhone. Do not treat Linux Swift tests or an unsigned simulator build as a physical-device pass.

### Native chat and conversation-history isolation

1. Configure a local model on the user's Project Freedom desktop and create a pairing session. Enter local-only mode in the iPhone app, open **Connect desktop**, scan the desktop QR code, and approve the iPhone on Windows. Create two conversations with clearly different first messages; confirm each receives its own title in the history menu.
2. Send messages in the first conversation, switch to the second, send different messages, then switch back. Confirm each thread shows only its own messages.
3. Force-quit Project Freedom and relaunch. Re-enter local-only mode and confirm both conversations and their messages are restored.
4. Start typing a draft and attach a text file, then switch conversations. Confirm the draft and pending attachment do not leak into the newly selected thread.
5. In Settings, clear local chat history. Confirm the local history is empty and a fresh conversation is available; relaunch and confirm the deleted threads do not return.
6. Sign in and create two cloud conversations. Switch between them and verify their histories remain separate after relaunch.
7. Sign out and enter local-only mode. Confirm cloud messages are not displayed in local mode. Sign back in and confirm local-only messages are not uploaded into cloud history.
8. Delete one cloud conversation and confirm only that thread disappears. Confirm the other cloud thread and all local-only threads remain intact.
9. Repeat the local history checks with internet/WAN access disabled while keeping the iPhone and desktop on the same local Wi-Fi network. Local conversations must remain usable through the paired desktop model, and no local-only conversation data should be sent to the Freedom Worker or any hosted AI/agent endpoint.
10. Record results separately for simulator and physical iPhone. App-process recreation is not a substitute for a physical-device persistence and permission check.

### Cloud account export and deletion

1. Sign in with Apple and open Settings.
2. Choose Prepare cloud data export. Confirm the export contains the documented server-side records and no credentials or encrypted secret material.
3. Use Share or save export to save a JSON copy to Files.
4. Confirm local-only chat history is not included in the cloud export.
5. Tap Delete cloud account data and inspect the confirmation text. Confirm it distinguishes Firebase sign-in, local iPhone chat, and third-party provider data from the Worker data being deleted.
6. Cancel once and verify no data changes. Repeat and confirm deletion succeeds; refresh Tasks and Approvals and confirm the cloud records are empty.
7. Confirm the Firebase sign-in remains active and local-only chat history remains available.
8. Verify the server-side export endpoint still rejects missing/invalid identity tokens and deletion affects only the authenticated user's Durable Object.

### Native Calendar, Reminders, Siri, and Shortcuts

1. Install a signed development build on a physical iPhone running a supported iOS version. Simulator compilation alone is not a pass.
2. From the chat screen, open the top-right app menu, choose Explore, then Calendar & Reminders. Grant Calendar and Reminders access. Confirm upcoming events and incomplete reminders load from the device's Apple data stores.
3. Deny one permission and confirm the app shows the appropriate unavailable state without exposing the other data type. Revoke permission in iPhone Settings and confirm the app directs the user to Settings rather than repeatedly prompting.
4. Add a harmless calendar event. Confirm the app creates a one-hour event in the default calendar and refreshes the list.
5. Add a reminder with a due date. Confirm it appears in the default Reminders list; mark it complete and confirm its removal from the incomplete list.
6. In Shortcuts, confirm both Project Freedom App Intents are discoverable. Run the reminder intent with a harmless title and due date; verify iOS permission and confirmation behavior, then confirm the reminder is created once.
7. Run the calendar-event intent with a harmless title and start time; verify the explicit confirmation, one-hour duration, selected default calendar, and single creation.
8. Test empty and over-200-character titles and confirm the intent rejects them without writing. Test denied/restricted permissions and missing default calendar/list behavior.
9. Cancel the system confirmation and verify no item is created. Repeat a successful action once and verify there are no duplicate writes from a single invocation.
10. Record device model, iOS version, permission states, Shortcuts discovery result, confirmation behavior, and redacted errors. Do not include event titles or private calendar contents in shared logs.

### Native Memoh chat

- Confirm connector removal requires an explicit destructive confirmation and refreshes the selected agent's connector list after success.
1. Sign in with Apple, open the app menu, choose Explore, then Connectors to connect a staging Memoh account.
2. Confirm the app lists only the signed-in user's agents and chat sessions.
3. Create a new conversation, load its history, and send a harmless message after enabling the external-tool approval safeguard.
4. Confirm the WebSocket connects through the Freedom Worker with a single-use ticket in the subprotocol, not in the URL or browser-visible provider token.
5. Trigger a harmless read-only tool approval from a staging bot. Confirm the exact tool and arguments are shown, then approve once or reject once and verify the server acknowledgement.
6. Stop a long-running harmless response and confirm Memoh acknowledges the abort.
7. Switch agents and sessions; verify messages do not leak across conversations and old sockets are closed.
8. Background the app and return. Confirm the UI reports a disconnected socket and can reconnect by refreshing/reselecting the conversation.
9. Confirm invalid/expired/replayed tickets, wrong bot IDs, and mismatched origins are rejected by the Worker.
10. Record device model, iOS version, handshake result, reconnect behavior, and redacted Worker/Memoh logs.

11. Trigger a structured user-input request from a staging agent with required text, single-select, multi-select, and optional custom-answer questions. Confirm required fields block submission when unanswered.
12. Submit valid answers and confirm the agent resumes; cancel a separate request and confirm Memoh acknowledges the cancellation.
13. Switch conversations while an input request is pending and confirm the old form and answer state are cleared.


### Native action approvals

1. Sign in with Apple using the configured Firebase test account, open the app menu, choose Explore, then Approvals.
2. Confirm the queue loads only the current account's actions and displays the tool, exact target, risk, expiry, and result/error.
3. Create or seed a test `web.search` proposal through the authenticated API. Confirm it can be reviewed and approved, then reaches completed/failed status and shows its result.
4. Create a test `web.open` proposal with a public HTTPS target. Confirm the exact target is displayed before approval.
5. Seed unsupported `file.read`, `email.read`, and consequential proposals. Confirm the app does not offer an approve button for unsupported adapters and allows cancellation while awaiting approval.
6. Confirm a consequential proposal cannot be approved from this UI; outbound messages, writes, deletes, purchases, payments, and account changes remain separately gated.
7. Sign in as a second test user and confirm that user's queue cannot see the first account's actions.
8. Confirm expired, already approved, cancelled, and replayed actions cannot be approved again.

### Read-only text file import

1. Open Chat and tap the paperclip button.
2. Select one or more TXT, Markdown, CSV, JSON, YAML, XML, or supported source/config text files from Files.
3. Confirm the selected filenames appear above the message composer and can be cleared before sending.
4. With a text file attached and the message field empty, confirm Send is enabled; send the file by itself and verify the provider receives its contents. Then attach a file with a question and confirm both are included.
5. Send a question about the selected files. Confirm the attachment text is included in the user message for the selected chat provider.
5. Try a binary image/PDF, unsupported extension, file larger than 200 KB, more than four files, and combined text over 6,000 characters. Confirm each is rejected before sending.
6. Confirm imported files are read only: Project Freedom does not edit, delete, or upload them to a file-storage provider. When using cloud chat, the selected text is included in the chat request and stored as part of chat history; use local PocketPal if the content should remain on-device.
7. Clear the attachment list before sending and confirm no file content is included.

### Sign-in, chat, and task queue

1. Launch Project Freedom and sign in using **Sign in with Apple**.
2. Confirm a Firebase session is created and the app loads chat/history.
3. Force-quit and relaunch. Confirm the Keychain refresh token restores the session.
4. Send a harmless cloud-chat message and confirm the response appears.
5. Create a harmless task. Confirm it is shown as awaiting approval and is not started automatically.
6. Tap **Approve & run** and confirm the task transitions into the approved/running state. This approval authorizes only the task's built-in text-only AI work; any consequential external action must have its own separate approval.
7. Confirm status and output update after the task runs. Cancel another pending task and confirm its status changes.
8. Sign out. Confirm the app returns to the Apple sign-in screen and the local refresh token is removed.

### Native PocketPal provider

1. In PocketPal, load a small model and enable its Local API server. Keep PocketPal active during testing.
2. In Project Freedom, open the top-right app menu and choose **Settings**. Enter PocketPal's same-device loopback URL and API key.
3. Save the key and confirm the UI reports that it is stored securely in iOS Keychain.
4. Tap **Test PocketPal connection** and confirm the loaded model is discovered.
5. Enable **Use PocketPal for chat**. Confirm the main conversation screen shows the local-provider indicator and a harmless prompt receives a response.
6. Stop PocketPal's Local API server and send another prompt. Confirm the app reports the PocketPal failure and does **not** silently send the message to cloud chat.
7. Restart PocketPal and confirm local chat works again.
8. Remove the saved API key. Confirm local chat is disabled and the key is no longer available.
9. If using a private HTTPS LAN endpoint rather than loopback, confirm the iOS Local Network permission prompt is clear and access is limited to the trusted network.

### Native Memoh agent chat

- Confirm the signed-in Firebase account is authorized for the Worker.
- Configure the Worker with `MEMOH_API_BASE_URL`, `FREEDOM_ENCRYPTION_KEY`, and the exact app origin `https://nappyhammer.github.io`.
- Connect Memoh in the native **Connectors** tab; verify the password is cleared and no upstream bearer token is returned to the app.
- Open **Agent Chat** and verify bot/session discovery and history loading.
- Confirm the safety attestation starts enabled. Verify sending is disabled if it is switched off.
- Send a harmless prompt. Confirm streamed text appears and the run can be stopped.
- Use a test agent configured to require approval for every external tool. Confirm pending approval displays the tool and arguments; approve once and reject once, and verify server acknowledgement.
- Confirm the Worker WebSocket handshake uses the single-use ticket subprotocol and exact configured Origin; confirm the ticket never appears in the URL.
- Background/foreground the app and verify the socket disconnects cleanly; reconnect by refreshing/reselecting the conversation.
- Verify an invalid/expired ticket, unconfigured Memoh server, or expired upstream session fails closed with a visible error.

### Native iPhone-to-Windows desktop pairing acceptance

This is a physical-device acceptance test. The unsigned simulator build and unit tests do not prove LAN reachability, iOS trust prompts, Keychain persistence, or Windows firewall behavior.

**Test setup**

- Install the current signed development build on a physical iPhone.
- Install the current Windows x64 Project Freedom artifact on a Windows 10/11 workstation.
- Connect both devices to the same trusted Wi-Fi network. Do not use a guest network that isolates clients.
- Keep the Windows workstation awake and the Project Freedom tray host running.
- Allow Project Freedom through Windows Defender Firewall for the private network only if Windows prompts. Do not create public-network or router port-forwarding rules.

**Successful pairing path**

1. Start Project Freedom from the Windows Start Menu. Confirm the tray icon appears and the local dashboard opens over HTTPS.
2. Open the dashboard and save the displayed certificate SHA-256 fingerprint for comparison. Do not share the owner token or pairing code.
3. Create a new one-time pairing session in the dashboard.
4. On the iPhone, open **Connect desktop** and enter the workstation's LAN HTTPS address, session ID, and code.
5. Tap **Inspect desktop identity**. Compare every fingerprint character with the Windows dashboard. Confirm only an exact match.
6. Tap **Pair this iPhone**. Confirm the pending request appears in the Windows dashboard with the correct device name.
7. Approve the request with only the minimum scopes required for the test. Confirm the owner token is never displayed in the iPhone UI or returned to the phone.
8. Confirm pairing completes and the iPhone stores the per-device credential in Keychain. Force-quit and relaunch the iPhone app; confirm the paired-device entry persists.
9. Confirm the Windows dashboard lists the paired device and selected scopes. Test only the capabilities granted by those scopes.
10. Revoke the device from the Windows dashboard. Confirm authenticated requests from that iPhone are rejected. Remove the local iPhone entry and confirm it does not restore access.

**Negative and recovery paths**

1. Enter an incorrect pairing code. Confirm no pending device is approved and no credential is stored.
2. Create a new session and let it expire. Confirm the expired code cannot be reused.
3. Inspect a desktop fingerprint, then change one character before confirmation. Confirm the UI does not permit pairing with a mismatched fingerprint.
4. Stop the Windows host during pairing. Confirm the iPhone reports a visible connection failure and does not create a partial Keychain credential.
5. Disable Wi-Fi or move the iPhone to an isolated guest network. Confirm the app reports the host as unreachable and does not attempt plaintext HTTP.
6. Restart the Windows host during an unfinished pairing. Confirm the in-memory session is invalidated and a new code is required.
7. Confirm revocation persists after restarting the Windows host and that the old device token remains invalid.
8. Confirm no owner token, pairing code, delivery secret, or device bearer token appears in screenshots, app logs, activity logs, or shared diagnostic output.

Record Windows version, iPhone model, iOS version, Wi-Fi topology (without SSIDs or private addresses), firewall prompt/result, pairing outcome, and redacted errors. Do not mark this acceptance test complete until every required step has been performed on the physical devices.

### Native security checks

- Confirm the PocketPal key is never stored in UserDefaults, chat history, logs, or screenshots.
- Confirm the local PocketPal HTTP exception applies only to loopback; non-loopback endpoints must use HTTPS.
- Confirm PocketPal requests do not include cookies, do not follow redirects, and do not fall back to cloud automatically.
- Confirm Firebase ID tokens are sent only in Authorization headers and the refresh token remains in Keychain.

## Local model

1. Open the Chat view and try the default **SmolLM2 360M · lowest memory** first. It requires WebGPU `shader-f16` support. If the browser reports that feature is unavailable, select **SmolLM2 360M · broader GPU compatibility** (q4f32, approximately 580 MB) and retry. The Qwen2.5 0.5B option is stronger but needs approximately 945 MB.
2. Tap **Load local AI**.
3. Confirm that WebGPU adapter checking starts, then model initialization/download progress appears.
4. Wait for the status to say the model is ready.
5. Send: \`Reply with exactly: FREEDOM LOCAL TEST PASSED\`.
6. Confirm that text appears progressively rather than only after the whole answer is finished.
7. Start a longer response and tap **Stop**. Confirm generation stops and the send control becomes available again.
8. Open Memory, save a harmless test note such as \`My test color is blue\`, then ask the model what the test color is.
9. Refresh the page and confirm saved chat history and notes still appear.
10. Tap **Unload model**. Confirm the status reports that the model is unloaded and the Load button becomes available.
11. Load the model again and confirm chat still works.

## Memoh connection (development bootstrap only)

Use only a Memoh server you trust. Direct browser sign-in is development-only and places the upstream token in the URL. Secure mode keeps the token server-side and uses Memoh's supported Authorization-header authentication for the upstream WebSocket.

1. Create a Memoh bot and paste in \`docs/PROJECT-FREEDOM-MEMOH-INSTRUCTIONS.md\`.
2. Ensure the bot requires approval for every external tool; do not enable auto-allowed external actions.
3. Connect using the Memoh API base URL configured by your server operator.
4. Select the bot, create or select a session, and send a harmless message.
5. If the server emits a tool approval, confirm the approval UI displays it and that approve/reject sends a one-time decision.
6. If the server requests user input, test a text response and a selection response.
7. Test Stop only with a harmless, read-only request.
8. Open Connected services and confirm the selected bot's connectors and status are listed.
9. Disable and re-enable a harmless connector; refresh and confirm the state persists.
10. For a connector marked as requiring authorization, prepare its reauthorization link, open it, complete OAuth, then refresh and confirm the status changes.
11. Disconnect only a test connector and confirm the explicit warning appears before its saved credentials are deleted.
12. Switch bots and confirm connector lists do not leak across bots; disconnect and confirm the connector panel and Apps link are cleared.

13. Disconnect and confirm the password field and session token are cleared.

The approval checkbox is only a user attestation. It does not enforce Memoh's server-side tool policy. Do not use the bootstrap for sensitive accounts or production work.

## PocketPal local API provider (optional)

This test requires PocketPal AI on the iPhone with its Local API server enabled. The app's local API feature or network access options may vary by PocketPal version and plan.

1. In PocketPal, load a small compatible model and start **Local API server**.
2. Keep the server bound to the device when using it from Safari on the same iPhone. If PocketPal requires **Allow web apps**, enable it only for the local testing session and understand that this permits browser-origin requests.
3. In Project Freedom, open **Tools → PocketPal** and use the displayed loopback endpoint when PocketPal is running on the same iPhone.
4. Tap **Test connection**. Confirm that model discovery succeeds and the available model is shown.
5. Enable PocketPal, save settings, return to Chat, and send a harmless prompt. Confirm a response is returned from the PocketPal model.
6. Disable PocketPal and confirm local chat returns to the built-in WebLLM provider when that model is loaded.
7. Disconnect PocketPal and confirm the API key field is cleared. Refresh the page and confirm the key was not persisted.
8. If testing from another device, use HTTPS and a trusted private network path. Do not expose PocketPal's unauthenticated HTTP port to the public internet.

Do not paste PocketPal API keys into chat, screenshots, issue reports, or repository files. A successful model-list check alone does not prove reliable long-running chat on iPhone; record the exact error and repeat with a short prompt if needed.

## Approved local tasks

1. Create a harmless text-only task and confirm it starts in the approval-required state.
2. Approve it, then run it with the loaded local model.
3. Run a task that takes longer than five minutes and confirm its lease is renewed while the app stays foregrounded.
4. Cancel an active task and confirm local generation stops and no result is saved as completed.
5. Simulate a dropped network response during task creation; retry the unchanged payload and confirm no duplicate task appears.
6. Refresh the app and confirm chat history and task output remain visible.

## What is not a pass yet

- The Cloudflare task API is a single-user prototype and has no planner or executor.
- No real iPhone/WebGPU run, live Memoh sign-in, or live Memoh end-to-end test has been completed by the project maintainers.
- Web search, image generation, email, file access, arbitrary iPhone app control, and durable autonomous task execution are not implemented in the current PWA.

## Report a failure

Record the iOS version, browser, the exact status/error text, which step failed, and whether it happened before or after the model began downloading. Do not share passwords, session tokens, API keys, or screenshots that expose private account data.


## Cloudflare Access task API mode (staging only)

This test requires a staging API hostname protected by a Cloudflare Access self-hosted application, an allow policy for the test user, the correct Access audience tag, and a same-site PWA/API origin where possible. Do not use the shared-token prototype mode for this test.

1. Enable **Use Cloudflare Access sign-in** in the Approvals task panel. Confirm the prototype token field becomes disabled.
2. Tap **Sign in to Access**. Complete the Cloudflare Access login in the opened Safari tab, then return to Project Freedom.
3. Tap **Connect / refresh**. Confirm the task list loads without entering or sending a Worker bearer token.
4. Create a harmless test task and confirm it appears after refresh.
5. Open the same PWA/API using a second authorized test identity. Confirm the first user's task is not listed.
6. Attempt to approve the first user's task using the second identity's task ID. Confirm the API returns not found and does not change the task.
7. Reuse the same idempotency key under both test identities with different task content. Confirm each user gets an independent task.
8. Sign out of Cloudflare Access, refresh, and confirm protected API requests fail closed.
9. Test on iPhone Safari and the installed PWA. Record whether Access cookies are sent, whether preflight succeeds, and whether cross-site cookie restrictions interfere.
10. Confirm the health endpoint reports `taskApiUserIsolationConfigured: true` but `multiUserReady: false`; this is task-level isolation, not proof that all of Project Freedom is production-ready.



11. In Cloudflare Access mode, use the account-data deletion endpoint from a test client and confirm only that user's task records are cleared; verify a second test user's task list is unchanged. This is not a full Freedom/Memoh account deletion flow.


## Secure Memoh bridge mode (staging only)

1. Configure Cloudflare Access for the API host and ensure the PWA's exact origin is allowed. Require Access on all normal API routes; add a narrow path-based bypass for `/memoh/bots/*/web/ws` only, because that route authenticates with a 30-second single-use encrypted ticket and validates the exact PWA Origin.
2. In the Memoh panel, enable **Use secure server-side Memoh bridge**. Confirm it automatically enables Cloudflare Access mode in the Approvals panel and disables the direct Memoh API URL field.
3. Sign in to Cloudflare Access using the Access login link in the Approvals panel.
4. Enter the Memoh username/password and connect. Confirm the password field clears after the request.
5. Confirm bot discovery, chat-session listing/creation, conversation history, connector listing, enable/disable, disconnect, and reauthorization work through the Worker.
6. With a staging token nearing expiry, confirm the Worker refreshes the Memoh session before REST and WebSocket use, updates the encrypted credential, and never returns either bearer token to the browser.
7. Inspect browser session storage and network responses. Confirm no Memoh bearer token appears in browser storage, response bodies, or request URLs.
8. Confirm secure mode requests a short-lived ticket from the Access-protected Worker and opens the Worker WebSocket with the `freedom-chat-v1` and encrypted one-time ticket subprotocols. Confirm the browser URL contains no Memoh bearer token and that live messages stream normally.
9. Disconnect. Confirm the Freedom-stored encrypted credential is deleted. Note that this does not revoke the upstream Memoh token; revoke it separately at the Memoh server if needed.
10. Use **Export my data** while signed in with Access. Verify the JSON download contains only the current user's task/action/audit data and Memoh connection metadata, with no provider token, password, lease token, or approval digest.
11. Repeat with a second Access user and verify they cannot see or use the first user's bots or stored session.
12. Record iPhone Safari/PWA behavior, Access cookie/preflight results, and redacted Worker logs. Do not mark the bridge production-ready based only on mocked upstream tests.



## Local plan-only action proposal flow

This test requires the local WebLLM model to load successfully and the task API to be in Cloudflare Access mode.

1. Load the local model and enable Cloudflare Access sign-in in the task panel.
2. In Approvals, enter a harmless planning objective that does not require inventing a recipient or file path.
3. Tap **Draft action proposals**. Confirm the local model is used and the status says planning is local with no tools/network.
4. Confirm proposals appear with exact tool, target, parameters, risk, and expiry; invalid tools or malformed parameters are rejected by the Worker.
5. Confirm the model has not sent email, changed files, browsed, purchased, or performed any other external action.
6. For a consequential proposal, tap **Review and approve** and confirm the exact tool/target in the confirmation dialog. Verify the status changes to approved-but-waiting-for-executor and that no external action occurs.
7. Cancel an approved-but-unclaimed proposal and confirm it becomes cancelled; an internal claim attempt must be rejected.
8. Confirm the action list is isolated to the signed-in Access user and appears in the server-data export.

The local planner only drafts proposals. It is not an autonomous executor and does not make external network requests.

## Native iPhone Calendar & Reminders

1. Launch the native app in local-only mode, open the app menu, choose Explore, then Calendar & Reminders. Confirm it is available without Firebase sign-in, Memoh, or a cloud Worker.
2. Tap **Grant Calendar & Reminders Access**. Confirm iOS presents the system permission prompts and the app explains why access is requested.
3. Grant access and confirm upcoming Calendar events and incomplete Reminders appear.
4. Add a harmless test event. Confirm it is created in the default iPhone calendar for the displayed one-hour duration.
5. Switch to Reminders, add a harmless test reminder, and confirm it appears in the Apple Reminders app.
6. Mark the test reminder complete and confirm the completion state is reflected in Reminders.
7. Deny access in iOS Settings and relaunch. Confirm the app shows the permission explanation, offers an **Open iPhone Settings** action instead of repeatedly requesting a permission iOS will not prompt for again, and does not crash or display stale private data.
8. Confirm the app does not upload event titles, dates, reminder titles, or reminder completion state to the Freedom Worker. No Calendar/Reminders operation should occur from an assistant-generated instruction without a direct user interaction in the native UI.
9. Repeat on a physical iPhone and record iOS version, permission choices, event creation result, reminder creation result, and any error text.
