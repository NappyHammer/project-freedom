test("local model load reports model-download networking separately from GPU memory failures", () => {
  assert.ok(app.includes("const networkFailure=navigator.onLine===false"));
  assert.ok(app.includes("The WebLLM runtime is bundled locally."));
  assert.ok(app.includes("model is not cached on this device yet"));
  assert.ok(app.includes("The browser may have run out of memory"));
  assert.match(app, /loadVerifiedWebLLM/);
});
