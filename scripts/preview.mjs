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
// Modes: empty | full | decided | setup | swipe | egger | veto | vote | runoff | done
const people = {};
const joinAs = async (names) => { for (const n of names) people[n] = (await ops(null, [{ op: "join", params: { name: n } }])).joined.token; };
const nomId = async (tmdb) => (await call(`/api/d${p}?p=${me}`, "GET")).fields.nominations.find((n) => n.tmdb_id === tmdb).id;
if (["full", "decided", "setup"].includes(mode)) {
  await ops(me, [{ op: "set_availability", params: { available_dates: ["2026-12-02", "2026-12-03", "2026-12-04"] } }]);
  await joinAs(["Priya", "Sam", "Alex", "Jordan"]);
  await ops(me, [{ op: "nominate", params: { movies: [{ tmdb_id: 949 }, { tmdb_id: 27205 }, { tmdb_id: 603 }] } }]);
  await ops(people.Priya, [{ op: "set_availability", params: { available_dates: ["2026-12-02", "2026-12-04"] } }, { op: "nominate", params: { movies: [{ tmdb_id: 1124 }] } }, { op: "vote", params: { nomination_ids: ["n1", "n2"] } }]);
  await ops(people.Sam, [{ op: "set_availability", params: { available_dates: ["2026-12-02", "2026-12-03"] } }, { op: "vote", params: { nomination_ids: ["n1", "n4"] } }]);
  await ops(people.Alex, [{ op: "set_availability", params: { available_dates: ["2026-12-02"] } }, { op: "nominate", params: { movies: [{ tmdb_id: 155 }] } }, { op: "vote", params: { nomination_ids: ["n2"] } }]);
  await ops(people.Priya, [{ op: "add_note", params: { text: "My place this time. Bring something to share." } }]);
  if (mode === "decided") await ops(me, [{ op: "decide", params: { date: "2026-12-02", nomination_id: "n1" } }]);
}
if (mode === "swipe") {
  await joinAs(["Ana"]);
  await ops(me, [{ op: "start_guided_pick", params: { preset: "swipe" } }]);
  await ops(me, [{ op: "nominate", params: { movies: [{ tmdb_id: 949 }, { tmdb_id: 27205 }] } }, { op: "finish_nominating", params: {} }]);
  await ops(people.Ana, [{ op: "nominate", params: { movies: [{ tmdb_id: 603 }, { tmdb_id: 1124 }, { tmdb_id: 155 }] } }, { op: "finish_nominating", params: {} }]);
}
if (mode === "egger") {
  // Fixed turn order (Priya, Sam, Dane) so the screenshot lands on Dane's turn after two cuts.
  await joinAs(["Priya", "Sam"]);
  await ops(me, [{ op: "start_guided_pick", params: { name: "The Egger", attendees: ["Priya", "Sam", "Dane"], stages: [{ type: "nominate", per_person: 2 }, { type: "eliminate", order: "join" }] } }]);
  await ops(me, [{ op: "nominate", params: { movies: [{ tmdb_id: 949 }, { tmdb_id: 27205 }] } }]);
  await ops(people.Priya, [{ op: "nominate", params: { movies: [{ tmdb_id: 603 }, { tmdb_id: 1124 }] } }]);
  await ops(people.Sam, [{ op: "nominate", params: { movies: [{ tmdb_id: 155 }, { tmdb_id: 11000 }] } }]);
  await ops(people.Priya, [{ op: "eliminate", params: { nomination_id: await nomId(11000) } }]);
  await ops(people.Sam, [{ op: "eliminate", params: { nomination_id: await nomId(27205) } }]);
}
if (["veto", "vote", "runoff", "done"].includes(mode)) {
  await joinAs(["Priya", "Sam", "Alex", "Jo"]);
  await ops(me, [{ op: "set_availability", params: { available_dates: ["2026-12-04"] } }, { op: "start_guided_pick", params: { preset: "slips" } }]);
  const picks = { Dane: 949, Priya: 27205, Sam: 603, Alex: 1124, Jo: 155 };
  const tok = { Dane: me, ...people };
  for (const [n, m] of Object.entries(picks)) await ops(tok[n], [{ op: "nominate", params: { movies: [{ tmdb_id: m }] } }]);
  if (mode !== "veto") {
    await ops(tok.Dane, [{ op: "veto", params: { nomination_id: await nomId(603) } }]);
    for (const n of ["Priya", "Sam", "Alex", "Jo"]) await ops(tok[n], [{ op: "veto", params: { abstain: true } }]);
  } else {
    await ops(tok.Priya, [{ op: "veto", params: { abstain: true } }]);
  }
  if (mode === "vote") {
    // show Priya's view mid-ballot
    await ops(tok.Sam, [{ op: "rank_vote", params: { ranking: [await nomId(27205), await nomId(949)] } }]);
  }
  if (mode === "runoff" || mode === "done") {
    const [A, B, D, E] = await Promise.all([949, 27205, 1124, 155].map(nomId));
    await ops(tok.Priya, [{ op: "rank_vote", params: { ranking: [A, B] } }]);
    await ops(tok.Sam, [{ op: "rank_vote", params: { ranking: [B, A] } }]);
    await ops(tok.Alex, [{ op: "rank_vote", params: { ranking: [D, E] } }]);
    await ops(tok.Jo, [{ op: "rank_vote", params: { ranking: [E, D] } }]);
    if (mode === "done") await ops(tok.Dane, [{ op: "runoff_vote", params: { nomination_id: E } }]);
  }
}
if (["lobby", "join", "suggest"].includes(mode)) {
  await ops(me, [{ op: "start_guided_pick", params: { preset: "swipe", lobby: true } }]);
  await joinAs(["Priya", "Sam"]);
  if (mode === "suggest") {
    await ops(me, [{ op: "begin_guided_pick", params: {} }, { op: "nominate", params: { movies: [{ tmdb_id: 949 }] } }]);
    await ops(people.Priya, [{ op: "nominate", params: { movies: [{ tmdb_id: 603 }] } }, { op: "finish_nominating", params: {} }]);
  }
}
const viewer = mode === "vote" ? people.Priya : mode === "join" ? null : me;
const wizardOnly = process.argv[3] === "wizard";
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
  await page.goto(`http://localhost:8787${name.endsWith("-wz") || name.endsWith("-wz-full") ? "/g" : ""}${p}${viewer ? `?p=${viewer}` : ""}`);
  await page.waitForTimeout(400);
  if (actions) await actions(page);
  console.log(name, await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, wide: [...document.querySelectorAll("body *")].filter(e => !e.closest(".board .list") && e.getBoundingClientRect().right > innerWidth + 1).map(e => e.tagName + "." + e.className + " " + Math.round(e.getBoundingClientRect().right)).slice(0, 8) })));
  await page.screenshot({ path: join(outDir, `${name}.png`), fullPage });
  await page.close();
}
// Phone wizard: what one screen looks like (viewport), and the whole screen (full page).
await shot(`${mode}-wz`, { width: 390, height: 844 }, null, false);
await shot(`${mode}-wz-full`, { width: 390, height: 844 });
if (!wizardOnly) await shot(`${mode}-desktop`, { width: 1280, height: 860 }, async (pg) => { const el = await pg.$(mode === "setup" ? "[data-setup]" : "[data-open]"); if (el) { await el.click(); await pg.waitForTimeout(300); } });
if (!wizardOnly) await shot(`${mode}-mobile`, { width: 390, height: 844 });
if (!wizardOnly) await shot(`${mode}-mobile-guide`, { width: 390, height: 844 }, async (pg) => {
  const panel = await pg.$(".gpanel");
  if (panel) await panel.screenshot({ path: join(outDir, `${mode}-mobile-guide-panel.png`) });
}, false);
if (!wizardOnly) await shot(`${mode}-mobile-what`, { width: 390, height: 844 }, async (pg) => { await pg.evaluate(() => document.getElementById("what").scrollIntoView()); await pg.waitForTimeout(200); }, false);
await browser.close();
server.close();
console.log("done", mode);
