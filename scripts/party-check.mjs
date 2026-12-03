// End-to-end party check: two phones play a Swipe match through the real UI, from /start
// to the result. No live socket in this harness, so phones reload to see each other's moves.
//
//   node --import ./test/stubs/register.js scripts/party-check.mjs
//   (needs Playwright; CHROMIUM_PATH=/path/to/chrome if its bundled browser isn't installed)
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));
const { default: worker } = await import(root + "/src/index.js");
const { fakeEnv, installFakeTmdb } = await import(root + "/test/helpers.js");
installFakeTmdb();
const env = fakeEnv();
const tmdbFetch = globalThis.fetch;
const server = createServer(async (req, res) => {
  if (req.url.includes("/ws")) { res.writeHead(404); return res.end(); }
  const body = req.method === "POST" ? await new Promise((r) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => r(d)); }) : undefined;
  const r = await worker.fetch(new Request("http://localhost:8788" + req.url, { method: req.method, headers: req.headers, body, redirect: "manual" }), env, {});
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(8788);

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const phone = async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await ctx.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ contentType: "text/css", body: "" }));
  await ctx.route("https://image.tmdb.org/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }));
  const pg = await ctx.newPage();
  pg.on("pageerror", (e) => console.log("PAGE ERROR", e.message));
  return pg;
};
const log = (...a) => console.log(...a);
const step = (pg) => new URL(pg.url()).pathname.split("/").pop();

// Host: /start/swipe → name → lobby
const host = await phone();
await host.goto("http://localhost:8788/start");
await host.fill('input[name="name"]', "Dane");
await host.fill('input[name="per_person"]', "2");
await Promise.all([host.waitForURL(/\/gp\/\w+\/lobby\?p=/), host.click('button[type="submit"]')]);
log("host after start:", step(host), "|", await host.textContent(".wz-h"));
const partyLink = await host.inputValue(".wz-share input");
log("party link:", partyLink.replace(/^http:\/\/localhost:8788/, ""));
if (!/^http:\/\/localhost:8788\/gp\/[A-Za-z0-9]{6}$/.test(partyLink)) { console.error("PARTY CHECK FAILED: party link isn't /gp/<id>"); process.exit(1); }

// Friend opens the party link, joins
const friend = await phone();
await friend.goto(partyLink);
log("friend lands on:", step(friend), "|", await friend.textContent(".wz-h"));
await friend.fill("#wzname", "Priya");
await friend.click('button[form="wzjoin"]');
await friend.waitForSelector('.wz[data-step="lobby"]');
log("friend after join:", new URL(friend.url()).pathname, "| token in URL:", /\?p=/.test(friend.url()));

// Host sees Priya, starts
await host.reload(); await host.waitForSelector(".wz-people");
log("host lobby people:", (await host.$$eval(".wz-people li", (l) => l.map((x) => x.textContent.trim()))).join(" / "));
await host.click("[data-wz-begin]");
await host.waitForSelector('.wz[data-step="suggest"]');
log("host:", step(host), "|", await host.textContent(".wz-steplabel"));

async function suggest(pg, q) {
  await pg.fill("#q", q);
  await pg.waitForSelector("#results .result");
  await pg.click("#results .result");
  await pg.waitForSelector(".wz-list .wz-row");
}
globalThis.fetch = tmdbFetch;
await suggest(host, "heat");
await host.click("[data-finish-nom]");
await host.waitForSelector('.wz[data-step="wait"]');
log("host after suggesting:", step(host), "|", await host.textContent(".wz-p"));

await friend.reload(); await friend.waitForSelector('.wz[data-step="suggest"]');
await suggest(friend, "matrix");
await suggest(friend, "prestige");
await friend.waitForSelector('.wz[data-step="swipe"]');
log("friend auto-advanced at 2 of 2 to:", step(friend));

// Swipe: Priya likes Heat via drag; Dane likes The Matrix (button), passes on The Prestige (arrow key)
const card = await friend.$("#swipecard");
const box = await card.boundingBox();
await friend.mouse.move(box.x + box.width / 2, box.y + 100);
await friend.mouse.down();
await friend.mouse.move(box.x + box.width / 2 + 180, box.y + 110, { steps: 8 });
await friend.mouse.up();
await friend.waitForSelector('.wz[data-step="wait"]');
log("friend after drag-right:", step(friend));

await host.reload(); await host.waitForSelector('.wz[data-step="swipe"]');
const first = await host.textContent("#swipecard .t");
if (first === "The Matrix") { await host.click('[data-swipe="yes"]'); await host.waitForTimeout(400); await host.keyboard.press("ArrowLeft"); }
else { await host.keyboard.press("ArrowLeft"); await host.waitForTimeout(400); await host.click('[data-swipe="yes"]'); }
await host.waitForSelector('.wz[data-step="result"]', { timeout: 5000 });
log("host:", step(host), "|", (await host.textContent(".wz-result h1")).trim(), "|", (await host.textContent(".wz-result .wz-p")).trim());
await friend.reload(); await friend.waitForSelector('.wz[data-step="result"]');
log("friend:", step(friend), "|", (await friend.textContent(".wz-result h1")).trim());
await Promise.all([friend.waitForURL(/\/gp\/\w+\/board\?p=/), friend.click('.wz-actions a[href*="/board"]')]);
await friend.waitForSelector(".answer");
log("friend's board:", new URL(friend.url()).pathname, "|", (await friend.textContent(".answer")).trim());
await browser.close(); server.close();

if (step(host) !== "result" || !/\/board$/.test(new URL(friend.url()).pathname)) { console.error("PARTY CHECK FAILED"); process.exit(1); }
console.log("PARTY CHECK PASSED");
