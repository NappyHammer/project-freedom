import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Cloudflare Durable Object uses SQLite storage for Workers Free compatibility", async () => {
  const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /name\s*=\s*"FREEDOM_STATE"/);
  assert.match(config, /class_name\s*=\s*"FreedomState"/);
  assert.match(config, /new_sqlite_classes\s*=\s*\[\s*"FreedomState"\s*\]/);
  assert.doesNotMatch(config, /new_classes\s*=/);
  assert.doesNotMatch(config, /storage\s*=\s*"legacy-kv"/);
});
