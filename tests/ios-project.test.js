import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('iOS custom Info.plist keys are written to a real plist', async () => {
  const spec = await read('ios/project.yml');
  assert.match(spec, /info:\n\s+path: App\/Info\.plist\n/);
  for (const key of ['FIREBASE_API_KEY', 'FREEDOM_API_BASE_URL']) {
    assert.ok(spec.includes(`        ${key}: $(${key})`), key);
    // Xcode ignores user-defined INFOPLIST_KEY_* settings.
    assert.ok(!spec.includes(`INFOPLIST_KEY_${key}`), key);
  }
});

test('iOS workflow generates the project where xcodebuild looks for it', async () => {
  const workflow = await read('.github/workflows/ios-build.yml');
  // XcodeGen's --project is an output directory, not the .xcodeproj path.
  assert.doesNotMatch(workflow, /--project \S+\.xcodeproj\s+- name|xcodegen generate.*--project/);
  assert.match(workflow, /-project ios\/ProjectFreedom\.xcodeproj/);
});
