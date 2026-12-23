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

test("Workers AI binding is configured for the free cloud agent", async () => {
  const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /\[ai\]\s*\n\s*binding\s*=\s*"AI"/);
});


test("Cloudflare Workers AI binding is configured for the cloud agent", async () => {
  const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /\[ai\]\s*binding\s*=\s*"AI"/);
});

test("Worker explicitly enables workers.dev and pins the GitHub Pages origin", async () => {
  const config = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /workers_dev\s*=\s*true/);
  assert.match(config, /FREEDOM_APP_ORIGIN\s*=\s*"https:\/\/nappyhammer\.github\.io"/);
});
