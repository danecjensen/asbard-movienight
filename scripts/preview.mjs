// Local visual check: runs the real Worker + DocObject in Node with a fake TMDB, seeds a demo board,
// and saves desktop + phone screenshots to dist/preview/. Needs Playwright with Chromium installed.
//
//   node --import ./test/stubs/register.js scripts/preview.mjs [full|decided|empty]
//   CHROMIUM_PATH=/path/to/chrome  (optional, if Playwright's bundled browser isn't installed)
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
import { createRequire } from "node:module";
// Local install first; otherwise a global one found through NODE_PATH.
const { chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));
const { default: worker } = await import(root + "/src/index.js");
const { fakeEnv, installFakeTmdb } = await import(root + "/test/helpers.js");
const outDir = join(root, "dist", "preview");
mkdirSync(outDir, { recursive: true });
installFakeTmdb();
const env = fakeEnv();
const realFetch = globalThis.fetch;

const server = createServer(async (req, res) => {
  if (req.url.includes("/ws")) { res.writeHead(404); return res.end(); }
  const body = req.method === "POST" ? await new Promise((r) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => r(d)); }) : undefined;
  const r = await worker.fetch(new Request("http://localhost:8787" + req.url, { method: req.method, headers: req.headers, body }), env, {});
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(8787);

const call = (path, method, body) => worker.fetch(new Request("http://localhost:8787" + path, { method, body: body && JSON.stringify(body) }), env, {}).then((r) => r.json());
const mode = process.argv[2] || "full";
const { share_url, personal_url } = await call("/api/docs", "POST", { type: "movie-night", title: "Friday movie night", name: "Dane", timezone: "America/Chicago" });
const p = new URL(share_url).pathname;
const me = new URL(personal_url).searchParams.get("p");
const ops = (token, o) => call(`/api/d${p}/ops`, "POST", { p: token, ops: o });
if (mode !== "empty") {
  await ops(me, [{ op: "set_availability", params: { available_dates: ["2026-12-02", "2026-12-03", "2026-12-04"] } }]);
  const people = {};
  for (const n of ["Priya", "Sam", "Alex", "Jordan"]) people[n] = (await ops(null, [{ op: "join", params: { name: n } }])).joined.token;
  await ops(me, [{ op: "nominate", params: { movies: [{ tmdb_id: 949 }, { tmdb_id: 27205 }, { tmdb_id: 603 }] } }]);
  await ops(people.Priya, [{ op: "set_availability", params: { available_dates: ["2026-12-02", "2026-12-04"] } }, { op: "nominate", params: { movies: [{ tmdb_id: 1124 }] } }, { op: "vote", params: { nomination_ids: ["n1", "n2"] } }]);
  await ops(people.Sam, [{ op: "set_availability", params: { available_dates: ["2026-12-02", "2026-12-03"] } }, { op: "vote", params: { nomination_ids: ["n1", "n4"] } }]);
  await ops(people.Alex, [{ op: "set_availability", params: { available_dates: ["2026-12-02"] } }, { op: "nominate", params: { movies: [{ tmdb_id: 155 }] } }, { op: "vote", params: { nomination_ids: ["n2"] } }]);
  await ops(people.Priya, [{ op: "add_note", params: { text: "My place this time. Bring something to share." } }]);
  if (mode === "decided") await ops(me, [{ op: "decide", params: { date: "2026-12-02", nomination_id: "n1" } }]);
}
globalThis.fetch = realFetch;

const colors = { heat: "#2d3e50", inc: "#3b3b3b", matrix: "#16351f", prestige: "#4a2e1d", tdk: "#1c1c2b" };
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
async function shot(name, viewport, actions, fullPage = true) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
  await page.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ contentType: "text/css", body: "" }));
  await page.route("https://image.tmdb.org/**", (route) => {
    const k = Object.keys(colors).find((c) => route.request().url().includes(c)) || "heat";
    route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="${colors[k]}"/><rect x="18" y="230" width="120" height="10" fill="#ffffff55"/><rect x="18" y="250" width="80" height="8" fill="#ffffff33"/></svg>` });
  });
  await page.goto(personal_url.replace(/^https?:\/\/[^/]+/, "http://localhost:8787"));
  await page.waitForTimeout(400);
  if (actions) await actions(page);
  console.log(name, await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, wide: [...document.querySelectorAll("body *")].filter(e => !e.closest(".board .list") && e.getBoundingClientRect().right > innerWidth + 1).map(e => e.tagName + "." + e.className + " " + Math.round(e.getBoundingClientRect().right)).slice(0, 8) })));
  await page.screenshot({ path: join(outDir, `${name}.png`), fullPage });
  await page.close();
}
await shot(`${mode}-desktop`, { width: 1280, height: 860 }, async (pg) => { const el = await pg.$('[data-open]'); if (el) await el.click(); });
await shot(`${mode}-mobile`, { width: 390, height: 844 });
await shot(`${mode}-mobile-what`, { width: 390, height: 844 }, async (pg) => { await pg.evaluate(() => document.getElementById("what").scrollIntoView()); await pg.waitForTimeout(200); }, false);
await browser.close();
server.close();
console.log("done", mode);
