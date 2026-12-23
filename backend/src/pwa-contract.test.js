import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const readText = path => readFileSync(new URL(path, root), "utf8");
const readBinary = path => readFileSync(new URL(path, root));

test("iOS PWA metadata includes standalone mode and a dedicated Apple touch icon", () => {
  const html = readText("index.html");
  const manifest = JSON.parse(readText("manifest.webmanifest"));
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /apple-mobile-web-app-capable[^>]+yes/);
  assert.match(html, /rel="apple-touch-icon" href="apple-touch-icon\.png"/);
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.some(icon => icon.src === "icon-192.png" && icon.sizes === "192x192" && icon.type === "image/png"));
  assert.ok(manifest.icons.some(icon => icon.src === "icon.svg"));
});

test("PWA raster icons are valid PNGs at their declared dimensions", () => {
  for (const [path, size] of [["apple-touch-icon.png", 180], ["icon-192.png", 192]]) {
    const png = readBinary(path);
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], path + " PNG signature");
    assert.equal(png.readUInt32BE(16), size, path + " width");
    assert.equal(png.readUInt32BE(20), size, path + " height");
  }
});

test("service worker precaches iOS icons and layout respects safe areas", () => {
  const sw = readText("sw.js");
  const css = readText("styles.css");
  assert.match(sw, /\.\/apple-touch-icon\.png/);
  assert.match(sw, /\.\/icon-192\.png/);
  assert.match(css, /env\(safe-area-inset-top\)/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
});
