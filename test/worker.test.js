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
  assert.deepEqual(parseDocUrl("https://moviebunch.com/gp/k7Rx2a/swipe?p=tok"), { space: "gp", doc: "k7Rx2a", key: "gp/k7Rx2a", token: "tok" });
  assert.equal(parseDocUrl("moviebunch.com/gp/k7Rx2a/board").key, "gp/k7Rx2a");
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

test("guided paths: /start is Swipe match, runs live at /gp/<path>/<run>, every step has a URL", async () => {
  const env = fakeEnv();
  const start = await (await worker.fetch(new Request("https://moviebunch.com/start"), env, {})).text();
  assert.match(start, /<h1>Swipe match<\/h1>/, "/start opens Swipe match directly");
  assert.doesNotMatch(start, /The Egger|Written slips/, "other processes aren't referenced");
  assert.equal((await worker.fetch(new Request("https://moviebunch.com/start/egger"), env, {})).status, 200, "still reachable, just unlisted");
  assert.equal((await worker.fetch(new Request("https://moviebunch.com/start/bowling"), env, {})).status, 404);
  assert.match(await (await worker.fetch(new Request("https://moviebunch.com/gp/swipe-match"), env, {})).text(), /<h1>Swipe match<\/h1>/, "the built-in path has its own page");
  for (const [from, to] of [["/gp", "/start"], ["/g", "/start"], ["/g/slips", "/start/slips"]]) {
    const r = await worker.fetch(new Request("https://moviebunch.com" + from), env, {});
    assert.equal(r.headers.get("location"), "https://moviebunch.com" + to, from);
  }

  const made = await (
    await worker.fetch(
      new Request("https://moviebunch.com/api/docs", {
        method: "POST",
        body: JSON.stringify({ type: "movie-night", title: "Movie party", name: "Dane", guided: { preset: "swipe", per_person: 7 } }),
      }),
      env,
      {},
    )
  ).json();
  assert.match(made.party_url, /^https:\/\/moviebunch\.com\/gp\/swipe-match\/[A-Za-z0-9]{8}$/);
  assert.equal(made.host_url, `${made.party_url}?p=${new URL(made.host_url).searchParams.get("p")}`);
  assert.equal(made.share_url, `${made.party_url}/board`);

  // An AI can use the party link directly.
  const host = await tool(worker, env, "get_document", { url: made.host_url });
  assert.equal(host.document.fields.process.status, "lobby");
  assert.equal(host.document.fields.process.stages[0].per_person, 2, "everyone adds exactly 2; the host can't change it");
  assert.equal(host.document.fields.process.stages[0].exact, true);
  assert.equal(host.document.party, true);
  assert.equal(host.document.fields.decision, null, "a party has no dates");
  assert.doesNotMatch(host.markdown, /## Dates|## Notes/);
  assert.equal(host.party_link, made.party_url);
  assert.equal(host.url, made.party_url);

  for (const step of ["", "/join", "/lobby", "/suggest", "/swipe", "/wait", "/result"]) {
    const page = await (await worker.fetch(new Request(made.party_url + step), env, {})).text();
    assert.match(page, /"mode":"wizard"/, step);
  }
  const boardPage = await (await worker.fetch(new Request(made.share_url), env, {})).text();
  assert.match(boardPage, /"mode":"board"/);
  const md = await (await worker.fetch(new Request(made.party_url + ".md"), env, {})).text();
  assert.match(md, /## Guided pick: Swipe match/);
  assert.equal((await worker.fetch(new Request("https://moviebunch.com/gp/swipe-match/zzzzzzzz"), env, {})).status, 404);
  const id = new URL(made.party_url).pathname.split("/")[3];
  assert.equal((await worker.fetch(new Request(`https://moviebunch.com/gp/someone-else/${id}`), env, {})).status, 404, "a run only answers at its own path");
  const old = await worker.fetch(new Request(`https://moviebunch.com/gp/${id}?p=x`), env, {});
  assert.equal(old.headers.get("location"), `${made.party_url}?p=x`, "v0.7 party links redirect");

  // A friend opens the party link, joins with their name, and is a player in the lobby.
  const joined = await (await worker.fetch(new Request(`https://moviebunch.com/api/d/gp/${id}/ops`, { method: "POST", body: JSON.stringify({ ops: [{ op: "join", params: { name: "Priya" } }] }) }), env, {})).json();
  assert.equal(joined.document.fields.process.you.taking_part, true);
  assert.equal(joined.document.fields.process.attendees.length, 2);
});

test("older /g/<space>/<doc> party links keep working", async () => {
  const env = fakeEnv();
  const created = await tool(worker, env, "create_document", { type: "movie-night", your_name: "Dane" });
  await tool(worker, env, "apply_operations", { url: created.personal_link, operations: [{ op: "start_guided_pick", params: { preset: "swipe", lobby: true } }] });
  const legacy = created.share_link.replace("https://moviebunch.com/", "https://moviebunch.com/g/");
  const page = await (await worker.fetch(new Request(legacy + "/lobby"), env, {})).text();
  assert.match(page, /"mode":"wizard"/);
  assert.equal(parseDocUrl(legacy + "/swipe").key, new URL(created.share_link).pathname.slice(1));
});

test("named guided paths: anyone can name one; each use is its own secret run", async () => {
  const env = fakeEnv();
  const post = (u, body) => worker.fetch(new Request("https://moviebunch.com" + u, { method: "POST", body: JSON.stringify(body) }), env, {});
  const made = await (await post("/api/paths", { name: "Dane's guided path" })).json();
  assert.equal(made.slug, "danes-guided-path");
  assert.equal(made.url, "https://moviebunch.com/gp/danes-guided-path");
  assert.equal((await post("/api/paths", { name: "Dane's Guided Path!" })).status, 409, "names are first come, first served");
  assert.equal((await post("/api/paths", { name: "Swipe match" })).status, 409, "built-in names are taken");
  assert.equal((await post("/api/paths", { name: "!" })).status, 400);
  const page = await (await worker.fetch(new Request(made.url), env, {})).text();
  assert.match(page, /Dane&#39;s guided path|Dane's guided path/);
  assert.equal((await worker.fetch(new Request("https://moviebunch.com/gp/nobody-made-this"), env, {})).status, 404);

  const runs = [];
  for (const name of ["Dane", "Ana"]) {
    runs.push(await (await post("/api/docs", { type: "movie-night", name, guided: { path: "danes-guided-path" } })).json());
  }
  for (const r of runs) assert.match(r.party_url, /^https:\/\/moviebunch\.com\/gp\/danes-guided-path\/[A-Za-z0-9]{8}$/);
  assert.notEqual(runs[0].party_url, runs[1].party_url, "two runs of one path are separate parties");
  const one = await tool(worker, env, "get_document", { url: runs[0].host_url });
  assert.equal(one.document.path, "danes-guided-path");
  assert.equal(one.document.fields.process.preset, "swipe");
  assert.equal(one.url, runs[0].party_url);
  assert.equal((await post("/api/docs", { type: "movie-night", name: "X", guided: { path: "nope-nope" } })).status, 404);
});

test("movies added before directors and cast were fetched get them filled in when the board is opened", async () => {
  const env = fakeEnv();
  const created = await tool(worker, env, "create_document", { type: "movie-night", title: "Old", your_name: "Dane" });
  const link = created.personal_link;
  await tool(worker, env, "apply_operations", { url: link, operations: [{ op: "nominate", params: { movies: [{ tmdb_id: 949 }] } }] });
  const stub = env.DOCS.get(parseDocUrl(link).key);
  const n = stub.state.doc.fields.nominations[0];
  delete n.movie.cast; delete n.movie.directors; // as an older version saved it
  stub.refreshed = false;
  stub.read(null);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(stub.state.doc.fields.nominations[0].movie.directors, ["Director of Heat"]);
  assert.equal(stub.state.doc.fields.nominations[0].movie.cast.length, 5);
  assert.equal(stub.state.doc.fields.nominations[0].status, "ready");
});
