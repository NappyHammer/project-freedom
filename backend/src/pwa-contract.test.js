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

test("main navigation and chat history share one drawer with no bottom bar or duplicate toggle", () => {
  const html = readText("index.html");
  const css = readText("styles.css");
  assert.match(html, /id="app-nav-toggle"[^>]+aria-controls="main-navigation"/);
  assert.doesNotMatch(html, /id="conversation-toggle"/);
  assert.ok(html.indexOf('data-view="settings"') < html.indexOf('class="drawer-history-title">Chat history</div>'));
  assert.ok(html.indexOf('class="drawer-history-title">Chat history</div>') < html.indexOf('id="conversation-sidebar"'));
  assert.match(css, /nav\\[aria-label="Main navigation"\\]\\.open/);
  assert.match(css, /#conversation-sidebar\\{position:static!important/);
  assert.match(css, /nav\\[aria-label="Main navigation"\\]\\{[\\s\\S]*?transform:translateX\\(-110%\\)!important/);
  assert.match(css, /main>\\.view\\.active\\{display:block!important/);
  assert.match(css, /main>#chat\\.view\\.active\\{display:flex!important/);
});

test("main navigation targets real, unique application views", () => {
  const html = readText("index.html");
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, "HTML element IDs must be unique");

  const navButtons = [...html.matchAll(/<button\b[^>]*class=["'][^"']*\bnav\b[^"']*["'][^>]*>/g)];
  const viewSections = [...html.matchAll(/<section\b[^>]*class=["'][^"']*\bview\b[^"']*["'][^>]*>/g)];
  const viewIds = new Set(viewSections.map(match => match[0].match(/\bid=["']([^"']+)["']/)?.[1]).filter(Boolean));
  assert.ok(navButtons.length > 0, "main navigation should expose at least one view");
  for (const button of navButtons) {
    const target = button[0].match(/\bdata-view=["']([^"']+)["']/)?.[1];
    assert.ok(target, "each navigation button needs a data-view target");
    assert.ok(viewIds.has(target), `navigation target "${target}" must have a matching .view section`);
  }
});

test("required app DOM selectors and service-worker assets resolve to shipped files", () => {
  const html = readText("index.html");
  const app = readText("app.js");
  const sw = readText("sw.js");
  const htmlIds = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]));
  const intentionallyAbsentOptionalSelectors = new Set(["app-nav-toggle"]);

  for (const match of app.matchAll(/\$\(["']#([A-Za-z][A-Za-z0-9_-]*)["']\)/g)) {
    if (intentionallyAbsentOptionalSelectors.has(match[1]) && !htmlIds.has(match[1])) continue;
    assert.ok(htmlIds.has(match[1]), `required app selector #${match[1]} must exist in index.html`);
  }

  const cacheFiles = sw.match(/const FILES=\[([\s\S]*?)\];/)?.[1];
  assert.ok(cacheFiles, "service worker must declare its shell precache list");
  for (const match of cacheFiles.matchAll(/["']([^"']+)["']/g)) {
    const asset = match[1];
    if (!asset.startsWith("./")) continue;
    const path = asset === "./" ? "index.html" : asset.slice(2).split("?")[0];
    assert.doesNotThrow(() => readText(path), `pre-cached asset ${asset} must exist`);
  }

  const cacheVersion = sw.match(/const CACHE=["']project-freedom-shell-v(\d+)["']/)?.[1];
  const appVersion = html.match(/src=["']app\.js\?v=(\d+)["']/)?.[1];
  assert.ok(cacheVersion, "service-worker cache version must be explicit");
  assert.ok(appVersion, "HTML app script must carry the cache-busting version");
  assert.equal(appVersion, cacheVersion, "HTML and service-worker versions must stay synchronized");
});
