test("local inference loads a locally bundled and integrity-verified WebLLM runtime", () => {
  assert.match(app, /loadVerifiedWebLLM/);
  assert.match(worker, /loadVerifiedWebLLM/);
  assert.doesNotMatch(app, /esm\.run\/@mlc-ai\/web-llm/);
  assert.doesNotMatch(worker, /esm\.run\/@mlc-ai\/web-llm/);
  assert.ok(readme.includes("bundled WebLLM runtime"));
  const capabilities = JSON.parse(inventory);
  const localInference = capabilities.capabilities.find(item => item.id === "local-text-inference");
  assert.ok(localInference?.limits.some(limit => /first model load still downloads model weights/.test(limit)));
});
