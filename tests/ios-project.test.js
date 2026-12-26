import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('iOS custom Info.plist keys are generated into a real plist', async () => {
  const spec = await read('ios/project.yml');
  assert.match(spec, /info:\n\s+path: App\/Info\.plist\n/);
  for (const key of ['FIREBASE_API_KEY', 'FREEDOM_API_BASE_URL', 'FREEDOM_APP_ORIGIN']) {
    assert.ok(spec.includes(`        ${key}:`), key);
    assert.ok(!spec.includes(`INFOPLIST_KEY_${key}`), key);
  assert.match(spec, /FIREBASE_API_KEY: "AIza[A-Za-z0-9_-]+"/);
  assert.match(spec, /FREEDOM_API_BASE_URL: "https:\/\/project-freedom-agent\.reaperexile30\.workers\.dev"/);
  assert.doesNotMatch(spec, /FIREBASE_API_KEY: \$\(FIREBASE_API_KEY\)/);
  assert.doesNotMatch(spec, /FREEDOM_API_BASE_URL: \$\(FREEDOM_API_BASE_URL\)/);
  }
});

test('iOS workflow generates the project where xcodebuild looks for it', async () => {
  const workflow = await read('.github/workflows/ios-build.yml');
  assert.doesNotMatch(workflow, /--project \S+\.xcodeproj\s+- name|xcodegen generate.*--project/);
  assert.match(workflow, /-project ios\/ProjectFreedom\.xcodeproj/);
  assert.match(workflow, /concurrency:\s+group: native-ios-v\d+-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\s+cancel-in-progress: false/);
  assert.match(workflow, /swift-core-tests-linux:[\s\S]*?timeout-minutes: 15/);
});

test('iPhone distribution uses guarded Apple cloud signing', async () => {
  const workflow = await read('.github/workflows/ios-testflight.yml');
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /upload_to_testflight:[\s\S]*?default: false/);
  assert.match(workflow, /authenticationKeyPath/);
  assert.match(workflow, /-allowProvisioningUpdates/);
  assert.match(workflow, /CODE_SIGN_STYLE=Automatic/);
  assert.match(workflow, /APP_STORE_CONNECT_PRIVATE_KEY/);
  assert.match(workflow, /if: inputs\.upload_to_testflight/);
  assert.match(workflow, /iTMSTransporter -m upload/);
  assert.doesNotMatch(workflow, /IOS_DISTRIBUTION_CERTIFICATE|PROVISIONING_PROFILE_BASE64/);
});

test('native iOS app uses a conversation-first layout and grouped Explore navigation', async () => {
  const app = await read('ios/App/ProjectFreedomApp.swift');
  assert.match(app, /WindowGroup \{ ConversationView\(\) \}/);
  assert.match(app, /NavigationStack \{[\s\S]*?Group \{/);
  assert.match(app, /Label\("Explore", systemImage: "square\.grid\.2x2"\)/);
  assert.match(app, /Label\("Settings", systemImage: "gearshape"\)/);
  assert.match(app, /\.accessibilityLabel\("App menu"\)/);
  assert.doesNotMatch(app, /TabView\s*\{/);
  assert.match(app, /private struct ToolsHubView: View/);
  assert.match(app, /@State private var workingOperationCount = 0/);
  assert.match(app, /private var isWorking: Bool \{ workingOperationCount > 0 \}/);
  assert.match(app, /NavigationLink\s*\{\s*LocalCalendarView\(\)/);
  assert.match(app, /NavigationLink\s*\{\s*ActionApprovalsView/);
  assert.match(app, /What can I help with\?/);
  assert.match(app, /\.font\(\.largeTitle\.weight\(\.semibold\)\)[\s\S]*?\.accessibilityAddTraits\(\.isHeader\)/);
  assert.match(app, /Freedom can make mistakes\. Check important information\."\)\s+\.font\(\.footnote\)/);
  assert.match(app, /Text\(formattedAssistantText\(message\.text\)\)/);
  assert.match(app, /\.scrollDismissesKeyboard\(\.interactively\)/);
  assert.match(app, /ScrollViewReader \{ proxy in/);
  assert.match(app, /proxy\.scrollTo\("conversation-bottom", anchor: \.bottom\)/);
  assert.match(app, /accessibilityHint\("Opens the iOS Files picker for Downloads, iCloud Drive, and other locations\."\)/);
  assert.match(app, /accessibilityHint\("Opens your iPhone photo library/);
  assert.match(app, /original images are never uploaded[\s\S]*?Choose a local model for private follow-up reasoning/);
  assert.match(app, /import PDFKit/);
  assert.match(app, /private func extractPDFText/);
  const photoImporter = app.slice(app.indexOf('private func importPhotos('), app.indexOf('private enum PhotoAnalysisError'));
  assert.match(photoImporter, /beginWorking\(\)/);
  assert.match(photoImporter, /Task\.detached\(priority: \.userInitiated\)/);
  assert.match(photoImporter, /CGImageSourceCreateThumbnailAtIndex/);
  assert.match(app, /guard !hasPhotoAnalysis else \{ throw AttachmentModeError\.separatePhotoAnalysis \}/);
  assert.match(app, /guard attachments\.isEmpty else \{ throw AttachmentModeError\.separatePhotoAnalysis \}/);
  assert.match(app, /maximumPDFBytes = 5 \* 1024 \* 1024/);
  assert.match(app, /maximumPDFPages = 25/);
  const fileImporter = app.slice(app.indexOf('private func importFiles(_ result:'), app.indexOf('private func extractPDFText'));
  assert.match(fileImporter, /guard size <= 5 \* 1024 \* 1024[\s\S]*?Data\(contentsOf: url/);
  assert.match(fileImporter, /guard size <= TextFileAttachment\.maximumFileBytes[\s\S]*?Data\(contentsOf: url/);
  assert.match(app, /[Ss]canned-image OCR is not supported/);
  assert.match(app, /accessibilityHint\("Sends your message to the selected AI provider\."\)/);
  assert.match(app, /guard !text\.isEmpty \|\| !attachments\.isEmpty else \{ return \}/);
  const sendMessage = app.slice(app.indexOf('private func sendMessage()'), app.indexOf('private func ensureFreshSession()'));
  assert.match(sendMessage, /let pendingAttachments = attachments/);
  assert.match(sendMessage, /var receivedReply = false/);
  assert.match(sendMessage, /receivedReply = true/);
  assert.match(sendMessage, /draft = text[\s\S]*?attachments = pendingAttachments/);
  assert.match(sendMessage, /if receivedReply[\s\S]*?reply was received, but conversation history could not refresh/);
  assert.match(app, /\(!draft\.trimmingCharacters\(in: \.whitespacesAndNewlines\)\.isEmpty \|\| !attachments\.isEmpty \|\| hasPhotoAnalysis\) && !isWorking/);
  assert.match(app, /AgentConversationSummary/);
  assert.match(app, /Conversation history/);
  assert.match(app, /accessibilityLabel\("Conversation history"\)\s+\.disabled\(isWorking\)/);
  assert.match(app, /createCloudConversation\(\)/);
  assert.match(app, /selectCloudConversation\(item\.id\)/);
  assert.match(app, /conversationID: activeCloudConversationID/);
  assert.match(app, /guard let freshSession = try await ensureFreshSession\(\) else \{\s+throw FirebaseAuthenticationError\.noStoredSession/);
  assert.match(app, /pendingCloudConversationDeletion/);
  const signOut = app.slice(app.indexOf('private func signOut()'), app.indexOf('private static func makeNonce()'));
  assert.match(signOut, /messages = \[\]/);
  assert.match(signOut, /draft = ""/);
  assert.match(signOut, /attachments = \[\]/);
  assert.match(signOut, /catch \{[\s\S]*?return[\s\S]*?authSession = nil/);
  assert.match(signOut, /saved session could not be removed/);
  assert.match(signOut, /guard let client = firebaseClient else/);
  assert.match(signOut, /try client\.signOut\(\)/);
  assert.match(app, /deleteCloudConversation\(conversation\)/);
  assert.match(app, /permanently deleted/);
  assert.equal(app.includes('\\\\('), false, 'Swift interpolation must not be escaped into a literal backslash');
  const enterLocalMode = app.slice(app.indexOf('private func enterLocalMode()'), app.indexOf('private func selectLocalConversation'));
  assert.match(enterLocalMode, /beginWorking\(\)/);
  assert.match(enterLocalMode, /defer \{ endWorking\(\) \}/);
  const loadHistory = app.slice(app.indexOf('private func loadHistory()'), app.indexOf('private func selectCloudConversation'));
  assert.match(loadHistory, /beginWorking\(\)/);
  assert.match(loadHistory, /defer \{ endWorking\(\) \}/);
  const selectLocal = app.slice(app.indexOf('private func selectLocalConversation'), app.indexOf('private func createLocalConversation'));
  assert.match(selectLocal, /beginWorking\(\)/);
  assert.match(selectLocal, /defer \{ endWorking\(\) \}/);
  assert.match(selectLocal, /draft = ""/);
  assert.match(selectLocal, /attachments = \[\]/);
  const createLocal = app.slice(app.indexOf('private func createLocalConversation'), app.indexOf('private var conversation'));
  assert.match(createLocal, /beginWorking\(\)/);
  assert.match(createLocal, /defer \{ endWorking\(\) \}/);
  const selectCloud = app.slice(app.indexOf('private func selectCloudConversation'), app.indexOf('private func deleteCloudConversation'));
  assert.match(selectCloud, /beginWorking\(\)/);
  assert.match(selectCloud, /defer \{ endWorking\(\) \}/);
  assert.match(selectCloud, /draft = ""/);
  assert.match(selectCloud, /attachments = \[\]/);
  const deleteCloud = app.slice(app.indexOf('private func deleteCloudConversation'), app.indexOf('private func createCloudConversation'));
  assert.match(deleteCloud, /beginWorking\(\)/);
  assert.match(deleteCloud, /defer \{ endWorking\(\) \}/);
  const createCloud = app.slice(app.indexOf('private func createCloudConversation'), app.indexOf('private func sendMessage'));
  assert.match(createCloud, /beginWorking\(\)/);
  assert.match(createCloud, /defer \{ endWorking\(\) \}/);
  assert.match(createCloud, /draft = ""/);
  assert.match(createCloud, /attachments = \[\]/);
  assert.match(app, /Local conversation history/);
  assert.match(app, /accessibilityLabel\("Local conversation history"\)\s+\.disabled\(isWorking\)/);
  assert.match(app, /isLocalOnlyMode \|\| \(authSession != nil && usePocketPalForChat\)/);
  assert.match(app, /onChange\(of: usePocketPalForChat\)[\s\S]*?await loadLocalChatHistoryIfNeeded\(\)[\s\S]*?await loadHistory\(\)/);
  const localPocketPalHistory = app.slice(app.indexOf('private func loadLocalChatHistoryIfNeeded()'), app.indexOf('private func loadHistory()'));
  assert.match(localPocketPalHistory, /localConversationStore\.loadConversations\(\)/);
  assert.match(localPocketPalHistory, /localConversationStore\.createConversation\(\)/);
  assert.ok(sendMessage.includes("else if usePocketPalForChat {"));
  assert.match(app, /if \(usePocketPalForChat \|\| useBuiltInLocalModel\),\s*let conversationID = selectedLocalConversationID/);
  assert.match(sendMessage, /let useBuiltInLocalModel = isLocalOnlyMode && !usePocketPalForChat/);
  assert.match(sendMessage, /localModelSession\.generate\(messages: messages\)/);
  assert.match(app, /@StateObject private var localModelSession = LocalModelSession\(\)/);
  assert.match(app, /LocalModelsView\(session: localModelSession\)/);
  const localSession = await read('ios/App/LocalModelSession.swift');
  const localEngine = await read('ios/Sources/FreedomCore/FreedomLocalLlamaEngine.swift');
  assert.match(localSession, /Formats a bounded recent transcript/);
  assert.match(localSession, /messages\.suffix\(12\)/);
  assert.match(localSession, /message\.role == \.user \? "User: " : "Assistant: "/);
  assert.match(localSession, /Model-specific GGUF chat-template rendering remains a separate capability/);
  assert.match(localEngine, /tokenizer\.encode\(prompt\)/);
  assert.match(localEngine, /Self\.greedyToken\(from: logits\)/);
  assert.match(app, /Button\("Exit local mode"\)[\s\S]*?\.disabled\(isWorking\)/);
  assert.match(app, /createLocalConversation\(\)/);
  assert.match(app, /selectLocalConversation\(item\.id\)/);
  assert.match(app, /save\(messages, for: conversationID\)/);
  const restoreSession = app.slice(app.indexOf('private func restoreSession()'), app.indexOf('private func loadHistory()'));
  assert.match(restoreSession, /!isWorking/);
  assert.match(restoreSession, /beginWorking\(\)/);
  assert.match(restoreSession, /defer \{ endWorking\(\) \}/);
  const clearLocal = app.slice(app.indexOf('private func clearLocalHistory()'), app.indexOf('private struct ToolsHubView'));
  assert.match(clearLocal, /beginWorking\(\)[\s\S]*?Task \{\s+defer \{ endWorking\(\) \}/);
  assert.match(clearLocal, /if isLocalOnlyMode \|\| usePocketPalForChat/);
});

test('active iOS sessions clear terminally invalid refresh credentials before returning to sign-in', async () => {
  const app = await read('ios/App/ProjectFreedomApp.swift');
  const refresh = app.slice(app.indexOf('private func ensureFreshSession()'), app.indexOf('private func signOut()'));
  assert.match(refresh, /invalidatesStoredSession == true/);
  assert.match(refresh, /try client\.signOut\(\)/);
  assert.match(refresh, /authSession = nil/);
  assert.match(refresh, /cloudConversations = \[\]/);
  assert.match(refresh, /messages = \[\]/);
  assert.match(refresh, /catch \{[\s\S]*?throw error/);
});

test('iOS restore reports when an invalid refresh credential cannot be removed from Keychain', async () => {
  const app = await read('ios/App/ProjectFreedomApp.swift');
  const restore = app.slice(app.indexOf('private func restoreSession()'), app.indexOf('private func loadLocalChatHistoryIfNeeded'));
  assert.match(restore, /invalidatesStoredSession == true[\s\S]*?do \{\s+try client\.signOut\(\)\s+\} catch \{[\s\S]*?could not remove its Keychain credential/);
  assert.doesNotMatch(restore, /try\? client\.signOut\(\)/);
});

test("Swift core tests have an independent Linux workflow", async () => {
  const workflow = await read(".github/workflows/swift-core.yml");
  assert.match(workflow, /swift-core-tests/);
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.match(workflow, /container: swift:6\.1\.2/);
  assert.match(workflow, /swift test --package-path ios/);
});

test("native inference pull requests run independent Swift core tests", async () => {
  const workflow = await read(".github/workflows/swift-core.yml");
  assert.match(workflow, /swift-core-tests/);
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.match(workflow, /container: swift:6\.1\.2/);
  assert.match(workflow, /swift test --package-path ios/);
});
