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

async function suggest(pg, q) {
  const before = await pg.$$eval(".wz-list .wz-row", (r) => r.length).catch(() => 0);
  await pg.fill("#q", q);
  await pg.waitForSelector("#results .result");
  await pg.click("#results .result");
  await pg.waitForFunction((n) => document.querySelectorAll(".wz-list .wz-row").length > n || document.querySelector('.wz[data-step="lobby"]') || location.pathname.endsWith("/board"), before).catch(() => {}); // the host's page moves to the board
}
// SHOTS=1 saves phone screenshots of each step to dist/preview/party-*.png
const { mkdirSync } = await import("node:fs");
const shot = async (pg, name) => { if (!process.env.SHOTS) return; mkdirSync(join(root, "dist/preview"), { recursive: true }); await pg.screenshot({ path: join(root, `dist/preview/party-${name}.png`), fullPage: true }); };
const fail = (why) => { console.error("PARTY CHECK FAILED: " + why); process.exit(1); };

// Host: /start → name → straight to adding 2 movies, then to the board (the party link is under Invite friends)
const host = await phone();
await host.goto("http://localhost:8788/start");
if (await host.$('input[name="per_person"]')) fail("the host still gets a how-many option");
await host.fill('input[name="name"]', "Dane");
await Promise.all([host.waitForURL(/\/gp\/swipe-match\/\w+\/suggest\?p=/), host.click('#start button[type="submit"]')]);
log("host after start:", step(host), "|", await host.textContent(".wz-h"));
const hostWizard = host.url().replace(/\/suggest\?/, "?");
if (await host.$(".wz-invite")) fail("the party link shouldn't be on the host's suggest screen");
globalThis.fetch = tmdbFetch;
await suggest(host, "heat");
await shot(host, "1-suggest");
log("host after 1:", await host.textContent(".wz-h"));
await suggest(host, "inception");
await host.waitForURL(/\/gp\/swipe-match\/\w+\/board\?p=/);
await host.waitForSelector(".answer");
log("host after 2:", new URL(host.url()).pathname, "|", (await host.textContent(".answer")).trim(), "| pot:", (await host.$$eval("#what .tile .t", (t) => t.map((x) => x.textContent))).join(", "));
if (await host.$("[data-wz-begin]")) fail("the host can start alone (one of their own movies would just win)");
if (await host.$(".guide .wz-share")) fail("the party link box should only be under Invite friends");
await shot(host, "1b-alone");
log("host alone:", (await host.textContent(".guide .glead")).trim());
await host.click('#what [data-open]');
await host.waitForSelector("#what .detail .facts");
await shot(host, "1a-opened");
log("opened a pot movie:", (await host.$$eval("#what .detail dt", (d) => d.map((x) => x.textContent))).join(", "));
await host.click('#what [data-open]');
await host.click("[data-open-invite]");
const partyLink = await host.inputValue(".drawer .panel input");
await shot(host, "1c-invite-menu");
log("party link (Invite friends):", partyLink.replace(/^http:\/\/localhost:8788/, ""));
if (!/^http:\/\/localhost:8788\/gp\/swipe-match\/[A-Za-z0-9]{8}$/.test(partyLink)) fail("party link isn't /gp/swipe-match/<run>");

// Friend opens the party link, joins, adds 2
const friend = await phone();
await friend.goto(partyLink);
await shot(friend, "2a-invite");
log("friend lands on:", step(friend), "|", await friend.textContent(".wz-h"), "|", (await friend.textContent(".wz-actions")).trim());
await friend.fill("#wzname", "Priya");
await friend.click('button[form="wzjoin"]');
await friend.waitForSelector('.wz[data-step="suggest"]');
await shot(friend, "2-friend-suggest");
log("friend after join:", step(friend), "| token in URL:", /\?p=/.test(friend.url()), "| invite strip:", !!(await friend.$(".wz-invite")));
await suggest(friend, "matrix");
await suggest(friend, "prestige");
await friend.waitForSelector('.wz[data-step="lobby"]');
log("friend after 2:", step(friend), "|", await friend.textContent(".wz-note"));

// Host's board shows both people with their movies in; Start, then swipe on the phone view
await host.reload(); await host.waitForSelector("[data-wz-begin]");
await shot(host, "3-lobby");
log("host board:", (await host.textContent(".answer")).trim(), "|", (await host.$$eval(".guide .wz-people li", (l) => l.map((x) => x.textContent.replace(/\s+/g, " ").trim()))).join(" / "));
await host.click("[data-wz-begin]");
await host.waitForSelector(".guide [data-swipe]");
await host.goto(hostWizard);
await host.waitForSelector('.wz[data-step="swipe"]');
await shot(host, "4-swipe");
log("host:", step(host), "|", await host.textContent(".wz-steplabel"), "|", (await host.textContent(".wz-main .wz-p.small"))?.trim());

// Swipes: Priya passes on both (drag left, then arrow); Dane likes The Matrix, passes on The Prestige → one match
await friend.reload(); await friend.waitForSelector('.wz[data-step="swipe"]');
const card = await friend.$("#swipecard");
const box = await card.boundingBox();
await friend.mouse.move(box.x + box.width / 2, box.y + 100);
await friend.mouse.down();
await friend.mouse.move(box.x + box.width / 2 - 180, box.y + 110, { steps: 8 });
await friend.mouse.up();
await friend.waitForTimeout(400);
await friend.keyboard.press("ArrowLeft");
await friend.waitForSelector('.wz[data-step="wait"]');
log("friend after swiping:", step(friend));

await host.reload(); await host.waitForSelector('.wz[data-step="swipe"]');
const first = await host.textContent("#swipecard .t");
if (first === "The Matrix") { await host.click('[data-swipe="yes"]'); await host.waitForTimeout(400); await host.keyboard.press("ArrowLeft"); }
else { await host.keyboard.press("ArrowLeft"); await host.waitForTimeout(400); await host.click('[data-swipe="yes"]'); }
await host.waitForSelector('.wz[data-step="result"]', { timeout: 5000 });
const won = (await host.textContent(".wz-result h1")).trim();
log("host:", step(host), "|", won, "|", (await host.textContent(".wz-result .wz-p")).trim());
if (won !== "The Matrix") fail("expected the one match to win");
await friend.reload(); await friend.waitForSelector('.wz[data-step="result"]');
await Promise.all([friend.waitForURL(/\/gp\/swipe-match\/\w+\/board\?p=/), friend.click('.wz-actions a[href*="/board"]')]);
await friend.waitForSelector(".answer");
const folders = await friend.$$eval(".folder", (f) => f.map((x) => x.id));
const voteButtons = await friend.$$("[data-vote], [data-pickmovie]");
await shot(friend, "5-board");
log("friend's board:", new URL(friend.url()).pathname, "|", (await friend.textContent(".answer")).trim(), "| folders:", folders.join(","), "| vote buttons:", voteButtons.length);
if (folders.join() !== "what" || voteButtons.length) fail("a party board shows only the What folder, with no voting");

// A named path: anyone can name one, and each start is a new private run under it
const third = await phone();
await third.goto("http://localhost:8788/start");
await third.click(".name-path summary");
await third.fill('input[name="pname"]', "Dane's movie nights");
await Promise.all([third.waitForURL(/\/gp\/danes-movie-nights$/), third.click('#name-path button[type="submit"]')]);
await shot(third, "6-named-path");
log("named path page:", new URL(third.url()).pathname, "|", await third.textContent("h1"));
await third.fill('#start input[name="name"]', "Ana");
await Promise.all([third.waitForURL(/\/gp\/danes-movie-nights\/\w+\/suggest\?p=/), third.click('#start button[type="submit"]')]);
log("run of the named path:", new URL(third.url()).pathname);

await browser.close(); server.close();
console.log("PARTY CHECK PASSED");
