import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { FALLBACK, MARK, isNight, themeScript, whereFrom, withTheme } from "../src/theme.js";
import { createHandler } from "../src/worker.js";
import { signKey } from "../src/lib/miniappkey.js";
import { DENIED_HTML } from "../src/denied.js";
import { readFileSync } from "node:fs";

const at = (iso) => Date.parse(iso);
const STEAMBOAT = { lat: 40.48, lon: -106.83 };

// ── The sun ──────────────────────────────────────────────────────────────────

test("Steamboat in December: day at noon, night in the evening and before dawn", () => {
  // Sunset there on 20 Dec is about 4:40pm MST (23:40 UTC); sunrise about 7:25am MST (14:25 UTC).
  assert.equal(isNight(STEAMBOAT.lat, STEAMBOAT.lon, at("2026-12-20T19:00:00Z")), false); // noon
  assert.equal(isNight(STEAMBOAT.lat, STEAMBOAT.lon, at("2026-12-20T23:20:00Z")), false); // 4:20pm, still up
  assert.equal(isNight(STEAMBOAT.lat, STEAMBOAT.lon, at("2026-12-21T00:00:00Z")), true); // 5:00pm, down
  assert.equal(isNight(STEAMBOAT.lat, STEAMBOAT.lon, at("2026-12-21T07:00:00Z")), true); // midnight
  assert.equal(isNight(STEAMBOAT.lat, STEAMBOAT.lon, at("2026-12-21T14:00:00Z")), true); // 7:00am, not yet
  assert.equal(isNight(STEAMBOAT.lat, STEAMBOAT.lon, at("2026-12-21T14:50:00Z")), false); // 7:50am, up
});

test("Chicago in June: long evenings stay light until after 8:20pm CDT", () => {
  assert.equal(isNight(FALLBACK.lat, FALLBACK.lon, at("2026-06-21T01:15:00Z")), false); // 8:15pm CDT
  assert.equal(isNight(FALLBACK.lat, FALLBACK.lon, at("2026-06-21T01:45:00Z")), true); // 8:45pm CDT
});

test("the southern hemisphere is the other way round", () => {
  // Sydney at 9pm AEDT in December is night; at 1pm it is day.
  assert.equal(isNight(-33.87, 151.21, at("2026-12-20T10:00:00Z")), true);
  assert.equal(isNight(-33.87, 151.21, at("2026-12-20T02:00:00Z")), false);
});

// ── Where ────────────────────────────────────────────────────────────────────

test("whereFrom reads Cloudflare's strings, rounds them, and falls back to US Central", () => {
  assert.deepEqual(whereFrom({ latitude: "40.48512", longitude: "-106.83171" }), { lat: 40.49, lon: -106.83 });
  assert.deepEqual(whereFrom(undefined), FALLBACK);
  assert.deepEqual(whereFrom({}), FALLBACK);
  assert.deepEqual(whereFrom({ latitude: "abc", longitude: "-10" }), FALLBACK);
  assert.deepEqual(whereFrom({ latitude: "95", longitude: "10" }), FALLBACK);
});

// ── The script, run as a browser would ────────────────────────────────────────

function run(script, { dark, ms }) {
  const attrs = {}; const meta = { content: "" };
  const root = { getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; } };
  const RealDate = Date;
  const ctx = {
    window: { matchMedia: () => ({ matches: dark, addEventListener() {} }) },
    matchMedia: () => ({ matches: dark, addEventListener() {} }),
    document: { documentElement: root, querySelector: () => ({ setAttribute: (k, v) => { meta[k] = v; } }), addEventListener() {} },
    setInterval() {},
    Date: { now: () => ms, parse: RealDate.parse },
    Math, JSON,
  };
  vm.runInNewContext(script.replace(/^<script>|<\/script>$/g, ""), ctx);
  return { theme: attrs["data-theme"], color: meta.content };
}
const colors = { light: "#light", dark: "#dark" };

test("the page goes dark for dark mode or after sunset, and is light otherwise", () => {
  const s = themeScript(STEAMBOAT, colors);
  const noon = at("2026-12-20T19:00:00Z"); const evening = at("2026-12-21T02:00:00Z");
  assert.deepEqual(run(s, { dark: false, ms: noon }), { theme: "light", color: "#light" });
  assert.deepEqual(run(s, { dark: true, ms: noon }), { theme: "dark", color: "#dark" });
  assert.deepEqual(run(s, { dark: false, ms: evening }), { theme: "dark", color: "#dark" });
});

test("both pages carry the marker in <head>, and withTheme fills it", () => {
  const page = readFileSync(new URL("../portfolio/ss/index.html", import.meta.url), "utf8");
  for (const html of [page, DENIED_HTML]) {
    assert.equal(html.split(MARK).length, 2, "exactly one marker");
    assert.ok(html.indexOf(MARK) < html.indexOf("</head>"));
    const out = withTheme(html, STEAMBOAT, colors);
    assert.ok(!out.includes(MARK));
    assert.match(out, /"lat":40\.48,"lon":-106\.83/);
  }
});

// ── Through the Worker ─────────────────────────────────────────────────────────

const secret = "s3cret-s3cret-s3cret-s3cret-0123";
const now = 1_000_000;
const roster = { TRIP: "t1", MAX_GIFTS: 3, ORGANIZERS: [], ADULTS: [{ id: "tom", name: "Tom", uid: "uid_tom" }], KIDS: [], BOOK_COUPLES: [] };
const env = {
  MINIAPP_KEY_SECRET: secret,
  ASSETS: { fetch: async () => new Response(`<html><head>${MARK}</head><body>hi</body></html>`, { headers: { "Content-Type": "text/html", "Content-Length": "48", ETag: '"x"' } }) },
};
const withCf = (r, cf) => (Object.defineProperty(r, "cf", { value: cf }), r);

test("the Worker stamps the visitor's sky into the page and the refusal, US Central without one", async () => {
  const h = createHandler({ roster, now: () => now, store: () => ({}) });
  const k = await signKey({ uid: "uid_tom", name: "Tom", trip: "t1", app: "ss", exp: now + 3600 }, secret);
  const cookie = "__Host-ms_ss=" + k;

  const page = await h(withCf(new Request("https://x.test/ss/", { headers: { Cookie: cookie } }), { latitude: "40.4851", longitude: "-106.8317" }), env);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("Cache-Control"), "private, no-store");
  assert.equal(page.headers.get("ETag"), null);
  const body = await page.text();
  assert.match(body, /"lat":40\.49,"lon":-106\.83/);
  assert.ok(body.endsWith("<body>hi</body></html>"));

  const refused = await h(new Request("https://x.test/ss/"), env);
  assert.equal(refused.status, 403);
  assert.match(await refused.text(), new RegExp(`"lat":${FALLBACK.lat},"lon":${FALLBACK.lon}`));
});
