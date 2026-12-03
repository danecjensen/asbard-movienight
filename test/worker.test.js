// End-to-end: the real Worker + DocObject, driven through /mcp and the web API, with a fake TMDB.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { parseDocUrl } from "../src/mcp.js";
import { fakeEnv, installFakeTmdb, rpc, tool } from "./helpers.js";

installFakeTmdb();

test("MCP handshake and tool list", async () => {
  const env = fakeEnv();
  const init = await rpc(worker, env, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "moviebunch");
  assert.match(init.result.instructions, /get_document first/);

  const notif = await worker.fetch(
    new Request("https://moviebunch.com/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }),
    env,
    {},
  );
  assert.equal(notif.status, 202);

  const list = await rpc(worker, env, "tools/list", {});
  assert.deepEqual(list.result.tools.map((t) => t.name), ["get_document", "search", "apply_operations", "create_document"]);

  const get = await worker.fetch(new Request("https://moviebunch.com/mcp"), env, {});
  assert.equal(get.status, 405);
});

test("parseDocUrl accepts full links, bare hosts and paths", () => {
  assert.deepEqual(parseDocUrl("https://moviebunch.com/AbC123/xYz7890?p=tok"), { space: "AbC123", doc: "xYz7890", key: "AbC123/xYz7890", token: "tok" });
  assert.equal(parseDocUrl("moviebunch.com/AbC123/xYz7890").key, "AbC123/xYz7890");
  assert.equal(parseDocUrl("AbC123/xYz7890.md").key, "AbC123/xYz7890");
  assert.throws(() => parseDocUrl("https://moviebunch.com/"), /Not a MovieBunch board link/);
  assert.equal(parseDocUrl("https://moviebunch.com/g/AbC123/xYz7890?p=tok").key, "AbC123/xYz7890", "party links work too");
  assert.equal(parseDocUrl("https://moviebunch.com/g/AbC123/xYz7890/swipe").key, "AbC123/xYz7890");
});

test("Dane's message: 'I can do Wednesday or Thursday, here are my top 5 movies'", async () => {
  const env = fakeEnv();
  const created = await tool(worker, env, "create_document", { type: "movie-night", title: "Movie night", your_name: "Dane" });
  assert.ok(!created.isError, JSON.stringify(created));
  const link = created.personal_link;

  const read = await tool(worker, env, "get_document", { url: link });
  assert.equal(read.document.you.name, "Dane");
  assert.ok(read.operations.some((o) => o.name === "set_availability"));
  assert.deepEqual(read.lookups.map((l) => l.name), ["movies"]);
  assert.ok(read.document.today.date);

  const found = await tool(worker, env, "search", { url: link, provider: "movies", query: "heat" });
  assert.equal(found.results[0].title, "Heat");
  assert.equal(found.results[0].year, 1995, "most popular match first");

  const edit = await tool(worker, env, "apply_operations", {
    url: link,
    agent_name: "Claude",
    base_version: read.document.version,
    operations: [
      { op: "set_availability", params: { available_dates: ["2026-12-02", "2026-12-03"] } },
      {
        op: "nominate",
        params: { movies: [{ tmdb_id: 949 }, { tmdb_id: 27205 }, { tmdb_id: 603 }, { title: "The Prestige" }, { title: "Dark Knight", year: 2008 }] },
      },
    ],
  });
  assert.ok(!edit.isError, JSON.stringify(edit));
  assert.equal(edit.results.length, 2);
  const noms = edit.document.fields.nominations;
  assert.equal(noms.length, 5);
  assert.ok(noms.every((n) => n.status === "ready"), "fast enrichment finishes before the response");
  assert.ok(noms.every((n) => n.movie.poster_url && n.movie.trailer_url && n.movie.overview));
  assert.equal(edit.document.fields.date_options.length, 2);
  const last = edit.document.activity.find((a) => a.via === "agent");
  assert.equal(last.agent, "Claude");
  assert.equal(last.name, "Dane");
  const nominated = edit.document.activity.find((a) => a.summary.startsWith("nominated"));
  assert.match(nominated.summary, /Heat \(1995\)/, "activity names movies nominated by id");
  assert.doesNotMatch(nominated.summary, /TMDB #/);
});

test("link without a personal token: join, then personal link is returned", async () => {
  const env = fakeEnv();
  const created = await tool(worker, env, "create_document", { type: "movie-night", your_name: "Dane" });
  const share = created.share_link;
  const read = await tool(worker, env, "get_document", { url: share });
  assert.equal(read.document.you, null);
  assert.match(read.note, /join/);

  const noJoin = await tool(worker, env, "apply_operations", { url: share, operations: [{ op: "vote", params: { nomination_ids: ["n1"] } }] });
  assert.equal(noJoin.isError, true);

  const joined = await tool(worker, env, "apply_operations", {
    url: share,
    operations: [
      { op: "join", params: { name: "Priya" } },
      { op: "set_availability", params: { available_dates: ["2026-12-03"] } },
    ],
  });
  assert.ok(joined.personal_link.startsWith(`${share}?p=`));
  assert.match(joined.tell_the_user, /Priya/);
  const again = await tool(worker, env, "get_document", { url: joined.personal_link });
  assert.equal(again.document.you.name, "Priya");
});

test("errors come back as tool errors with useful messages", async () => {
  const env = fakeEnv();
  const missing = await tool(worker, env, "get_document", { url: "https://moviebunch.com/zzzzzz/zzzzzzzzzz" });
  assert.equal(missing.isError, true);
  assert.match(missing.error, /not found/i);

  const created = await tool(worker, env, "create_document", { type: "movie-night", your_name: "Dane" });
  const bad = await tool(worker, env, "apply_operations", {
    url: created.personal_link,
    operations: [{ op: "set_availability", params: { available_dates: ["next wednesday"] } }],
  });
  assert.equal(bad.isError, true);
  assert.match(bad.error, /YYYY-MM-DD/);

  const badProvider = await tool(worker, env, "search", { url: created.personal_link, provider: "places", query: "x" });
  assert.match(badProvider.error, /Available: movies/);
});

test("slow movie API: edit returns quickly and details fill in afterwards", async () => {
  installFakeTmdb({ delayMs: 3200 });
  try {
    const env = fakeEnv();
    const created = await tool(worker, env, "create_document", { type: "movie-night", your_name: "Dane" });
    const t0 = Date.now();
    const edit = await tool(worker, env, "apply_operations", {
      url: created.personal_link,
      operations: [{ op: "nominate", params: { movies: [{ tmdb_id: 949 }] } }],
    });
    assert.ok(Date.now() - t0 < 3100, "did not wait for the slow API");
    assert.equal(edit.document.fields.nominations[0].status, "loading");
    assert.match(edit.note, /still loading/);
    await new Promise((r) => setTimeout(r, 1600));
    const later = await tool(worker, env, "get_document", { url: created.personal_link });
    assert.equal(later.document.fields.nominations[0].status, "ready");
  } finally {
    installFakeTmdb();
  }
});

test("web routes: create, page, markdown, ops, search", async () => {
  const env = fakeEnv();
  const res = await worker.fetch(
    new Request("https://moviebunch.com/api/docs", {
      method: "POST",
      body: JSON.stringify({ type: "movie-night", title: "</script><script>alert(1)</script>", name: "Dane", timezone: "America/Chicago" }),
    }),
    env,
    {},
  );
  const { share_url, personal_url } = await res.json();
  assert.equal(res.status, 200);

  const page = await (await worker.fetch(new Request(personal_url), env, {})).text();
  assert.ok(!page.includes("</script><script>alert(1)"), "title is escaped in HTML and boot JSON");
  assert.match(page, /\/mcp/);

  const md = await worker.fetch(new Request(`${share_url}.md`), env, {});
  assert.match(md.headers.get("content-type"), /markdown/);
  assert.match(await md.text(), /No movies nominated yet/);

  const token = new URL(personal_url).searchParams.get("p");
  const path = new URL(share_url).pathname;
  const ops = await worker.fetch(
    new Request(`https://moviebunch.com/api/d${path}/ops`, {
      method: "POST",
      body: JSON.stringify({ p: token, ops: [{ op: "add_note", params: { text: "My place, 7pm" } }] }),
    }),
    env,
    {},
  );
  const opsBody = await ops.json();
  assert.equal(opsBody.document.fields.notes[0].text, "My place, 7pm");

  const search = await (await worker.fetch(new Request(`https://moviebunch.com/api/d${path}/search?provider=movies&q=matrix`), env, {})).json();
  assert.equal(search.results[0].id, 603);

  const notFound = await worker.fetch(new Request("https://moviebunch.com/nope/nopenope"), env, {});
  assert.equal(notFound.status, 404);
});

test("an AI sets up a custom guided pick from someone's own rules, and reads where it stands", async () => {
  const env = fakeEnv();
  const created = await tool(worker, env, "create_document", { type: "movie-night", your_name: "Dane" });
  const link = created.personal_link;
  const started = await tool(worker, env, "apply_operations", {
    url: link,
    agent_name: "Claude",
    operations: [
      {
        op: "start_guided_pick",
        params: {
          name: "Two each, then 3-2-1",
          rules: "Everyone suggests two movies.\nThen vote: 3 points for your favorite, 2 for second, 1 for third.\nNo spoilers.",
          stages: [{ type: "nominate", per_person: 2 }, { type: "vote", points: [3, 2, 1] }],
        },
      },
      { op: "nominate", params: { movies: [{ tmdb_id: 949 }, { tmdb_id: 603 }] } },
    ],
  });
  assert.ok(!started.isError, JSON.stringify(started));
  const read = await tool(worker, env, "get_document", { url: link });
  const p = read.document.fields.process;
  assert.equal(p.name, "Two each, then 3-2-1");
  assert.equal(p.step.type, "vote", "Dane was the only person, so suggesting finished and voting began");
  assert.deepEqual(p.stages.map((s) => s.type), ["nominate", "vote"]);
  assert.match(read.markdown, /## Guided pick: Two each, then 3-2-1 \(step 2 of 2\)/);
  assert.match(read.markdown, /> No spoilers\./);
  assert.match(read.markdown, /rank_vote/);
  assert.ok(read.operations.some((o) => o.name === "start_guided_pick" && /Swipe match/.test(o.description)));
});

test("branding: MovieBunch on every page and in the MCP handshake", async () => {
  const env = fakeEnv();
  const landing = await (await worker.fetch(new Request("https://moviebunch.com/"), env, {})).text();
  assert.match(landing, /<title>MovieBunch 🍿/);
  assert.match(landing, /class="wordmark" href="\/">MovieBunch <span aria-hidden="true">&#x1F37F;<\/span>/);
  assert.match(landing, /moviebunch\.com\/mcp/);
  const created = await tool(worker, env, "create_document", { type: "movie-night", title: "Friday", your_name: "Dane" });
  const page = await (await worker.fetch(new Request(created.personal_link), env, {})).text();
  assert.match(page, /<title>Friday · MovieBunch<\/title>/);
  assert.match(page, /window\.__MOVIEBUNCH__/);
  const app = await (await worker.fetch(new Request("https://moviebunch.com/app.js"), env, {})).text();
  assert.match(app, /MovieBunch <span aria-hidden="true">&#x1F37F;<\/span>/);
  assert.doesNotMatch(landing + page + app, /asbard/i);
});

test("www redirects to the bare domain, keeping the path and personal token", async () => {
  const res = await worker.fetch(new Request("https://www.moviebunch.com/AbC123/xYz7890?p=tok"), fakeEnv(), {});
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "https://moviebunch.com/AbC123/xYz7890?p=tok");
});

test("movie party URLs: /start pages (and /g redirects), party links and every wizard step under /g/: one-step party creation, and a URL for every wizard step", async () => {
  const env = fakeEnv();
  const start = await worker.fetch(new Request("https://moviebunch.com/start"), env, {});
  assert.equal(start.status, 200);
  const startHtml = await start.text();
  for (const k of ["swipe", "egger", "slips"]) assert.match(startHtml, new RegExp(`href="/start/${k}"`));
  assert.equal((await worker.fetch(new Request("https://moviebunch.com/start/swipe"), env, {})).status, 200);
  assert.equal((await worker.fetch(new Request("https://moviebunch.com/start/bowling"), env, {})).status, 404);

  const g = await worker.fetch(new Request("https://moviebunch.com/g/slips"), env, {});
  assert.equal(g.status, 302);
  assert.equal(g.headers.get("location"), "https://moviebunch.com/start/slips");
  assert.equal((await worker.fetch(new Request("https://moviebunch.com/g"), env, {})).headers.get("location"), "https://moviebunch.com/start");

  const res = await worker.fetch(
    new Request("https://moviebunch.com/api/docs", {
      method: "POST",
      body: JSON.stringify({ type: "movie-night", title: "Movie party", name: "Dane", guided: { preset: "swipe", per_person: 3 } }),
    }),
    env,
    {},
  );
  const made = await res.json();
  assert.match(made.party_url, /^https:\/\/moviebunch\.com\/g\/\w+\/\w+$/);
  assert.match(made.host_url, /^https:\/\/moviebunch\.com\/g\/\w+\/\w+\?p=\w+$/);

  const host = await tool(worker, env, "get_document", { url: made.personal_url });
  const p = host.document.fields.process;
  assert.equal(p.status, "lobby");
  assert.equal(p.stages[0].per_person, 3);
  assert.match(p.rules, /up to 3 movies/);
  assert.equal(host.party_link, made.party_url);

  for (const step of ["", "/join", "/lobby", "/suggest", "/swipe", "/vote", "/wait", "/result"]) {
    const r = await worker.fetch(new Request(made.party_url + step), env, {});
    assert.equal(r.status, 200, step);
    const page = await r.text();
    assert.match(page, /"mode":"wizard"/);
    assert.match(page, /<body class="wizard">/);
  }
  assert.equal((await worker.fetch(new Request("https://moviebunch.com/g/zzzzzz/zzzzzzzzzz"), env, {})).status, 404);

  // A friend opens the party link, joins with their name, and is in the lobby as a player.
  const path = new URL(made.party_url).pathname.replace(/^\/g/, "");
  const joined = await (await worker.fetch(new Request(`https://moviebunch.com/api/d${path}/ops`, { method: "POST", body: JSON.stringify({ ops: [{ op: "join", params: { name: "Priya" } }] }) }), env, {})).json();
  assert.equal(joined.document.fields.process.you.taking_part, true);
  assert.equal(joined.document.fields.process.attendees.length, 2);
});
