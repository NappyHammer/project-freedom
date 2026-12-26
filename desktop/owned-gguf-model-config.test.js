import test from "node:test";
import assert from "node:assert/strict";
import { readOwnedGGUFModelConfiguration } from "./owned-gguf-model-config.js";

test("leaves the built-in GGUF adapter disabled when no model is selected", () => {
  assert.equal(readOwnedGGUFModelConfiguration({}), null);
});

test("requires an explicit absolute model path and license record together", () => {
  assert.throws(
    () => readOwnedGGUFModelConfiguration({ FREEDOM_GGUF_MODEL_PATH: "/models/model.gguf" }),
    /configured together/
  );
  assert.throws(
    () => readOwnedGGUFModelConfiguration({ FREEDOM_GGUF_LICENSE_ID: "MIT" }),
    /configured together/
  );
  assert.throws(
    () => readOwnedGGUFModelConfiguration({
      FREEDOM_GGUF_MODEL_PATH: "models/model.gguf",
      FREEDOM_GGUF_LICENSE_ID: "MIT"
    }),
    /absolute local file path/
  );
  assert.throws(
    () => readOwnedGGUFModelConfiguration({
      FREEDOM_GGUF_MODEL_PATH: "/models/model" + String.fromCharCode(0) + ".gguf",
      FREEDOM_GGUF_LICENSE_ID: "MIT"
    }),
    /absolute local file path/
  );
});

test("applies conservative defaults to an explicitly selected local model", () => {
  assert.deepEqual(readOwnedGGUFModelConfiguration({
    FREEDOM_GGUF_MODEL_PATH: "/models/model.gguf",
    FREEDOM_GGUF_LICENSE_ID: "reviewed-model-license"
  }), {
    modelPath: "/models/model.gguf",
    licenseId: "reviewed-model-license",
    maxModelBytes: 512 * 1024 * 1024,
    maxDecodedElements: 32 * 1024 * 1024,
    maxContextTokens: 4096,
    maxGenerationTokens: 1024,
    defaultOutputTokens: 512
  });
});

test("accepts bounded overrides and rejects unsafe resource limits", () => {
  const config = readOwnedGGUFModelConfiguration({
    FREEDOM_GGUF_MODEL_PATH: "/models/model.gguf",
    FREEDOM_GGUF_LICENSE_ID: "Apache-2.0",
    FREEDOM_GGUF_MAX_MODEL_BYTES: String(1024 * 1024 * 1024),
    FREEDOM_GGUF_MAX_DECODED_ELEMENTS: "64000000",
    FREEDOM_GGUF_MAX_CONTEXT_TOKENS: "8192",
    FREEDOM_GGUF_MAX_GENERATION_TOKENS: "2048",
    FREEDOM_GGUF_DEFAULT_OUTPUT_TOKENS: "256"
  });
  assert.equal(config.maxModelBytes, 1024 * 1024 * 1024);
  assert.equal(config.maxDecodedElements, 64000000);
  assert.equal(config.maxContextTokens, 8192);
  assert.equal(config.maxGenerationTokens, 2048);
  assert.equal(config.defaultOutputTokens, 256);

  for (const value of ["0", "-1", "1.5", "Infinity", "999999999999999999999"]) {
    assert.throws(() => readOwnedGGUFModelConfiguration({
      FREEDOM_GGUF_MODEL_PATH: "/models/model.gguf",
      FREEDOM_GGUF_LICENSE_ID: "MIT",
      FREEDOM_GGUF_MAX_CONTEXT_TOKENS: value
    }));
  }
  assert.throws(() => readOwnedGGUFModelConfiguration({
    FREEDOM_GGUF_MODEL_PATH: "/models/model.gguf",
    FREEDOM_GGUF_LICENSE_ID: "MIT",
    FREEDOM_GGUF_MAX_GENERATION_TOKENS: "64",
    FREEDOM_GGUF_DEFAULT_OUTPUT_TOKENS: "128"
  }), /cannot exceed/);
});

test("does not silently ignore resource limits without a selected model", () => {
  assert.throws(() => readOwnedGGUFModelConfiguration({
    FREEDOM_GGUF_MAX_MODEL_BYTES: "1048576"
  }), /require an explicitly selected model path/);
});
