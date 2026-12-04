import test from "node:test";
import assert from "node:assert/strict";
import { createDoc, runOperations, applyEnrichment, publicDoc, markdownOf } from "../src/engine.js";
import { movieNight } from "../src/types/movie-night.js";
import { validate } from "../src/util.js";
import { installFakeTmdb, calls } from "./helpers.js";

installFakeTmdb();
const env = { TMDB_TOKEN: "x".repeat(40) };

function fresh() {
  const { doc, secrets, creatorToken } = createDoc({ type: "movie-night", title: "Movie night", creatorName: "Dane" });
  let state = { doc, secrets };
  const run = async (ops, token = creatorToken, extra = {}) => {
    const out = await runOperations(() => state, ops, { token, via: "web", env, ...extra });
    state = { doc: out.doc, secrets: out.secrets };
    return out;
  };
  return { get state() { return state; }, run, token: creatorToken };
}

test("validator catches bad params", () => {
  const schema = movieNight.operations.add_date_options.params;
  assert.deepEqual(validate(schema, { dates: ["2026-12-02"] }), []);
  assert.match(validate(schema, { dates: ["Wednesday"] })[0], /YYYY-MM-DD/);
  assert.match(validate(schema, {})[0], /required/);
});

test("set_availability: replace by default, add with replace=false, remove with unavailable_dates", async () => {
  const d = fresh();
  await d.run([{ op: "set_availability", params: { available_dates: ["2026-12-02", "2026-12-03"] } }]);
  const pid = Object.keys(d.state.doc.participants)[0];
  const avail = () => d.state.doc.fields.date_options.filter((o) => o.available.includes(pid)).map((o) => o.date);
  assert.deepEqual(avail(), ["2026-12-02", "2026-12-03"]);

  await d.run([{ op: "set_availability", params: { available_dates: ["2026-12-04"], replace: false } }]);
  assert.deepEqual(avail(), ["2026-12-02", "2026-12-03", "2026-12-04"]);

  await d.run([{ op: "set_availability", params: { unavailable_dates: ["2026-12-03"] } }]);
  assert.deepEqual(avail(), ["2026-12-02", "2026-12-04"]);

  await d.run([{ op: "set_availability", params: { available_dates: ["2026-12-03"] } }]);
  assert.deepEqual(avail(), ["2026-12-03"], "plain statement of availability replaces the old one");
});

test("nominate by id and by title; duplicates skipped; nominator votes", async () => {
  const d = fresh();
  const out = await d.run([
    { op: "nominate", params: { movies: [{ tmdb_id: 27205 }, { title: "Heat", year: 1995 }, { title: "matrix" }] } },
  ]);
  const noms = d.state.doc.fields.nominations;
  assert.deepEqual(noms.map((n) => n.tmdb_id), [27205, 949, 603]);
  assert.ok(noms.every((n) => n.status === "loading" && n.votes.length === 1));
  assert.equal(out.enrich.length, 3);

  const again = await d.run([{ op: "nominate", params: { movies: [{ tmdb_id: 949 }] } }]);
  assert.match(again.results[0].summary, /already nominated/);
  assert.equal(d.state.doc.fields.nominations.length, 3);
});

test("unresolvable title fails the whole batch and changes nothing", async () => {
  const d = fresh();
  const before = structuredClone(d.state.doc);
  await assert.rejects(
    d.run([
      { op: "add_note", params: { text: "popcorn" } },
      { op: "nominate", params: { movies: [{ title: "Definitely Not A Real Movie" }] } },
    ]),
    /Couldn't find: Definitely Not A Real Movie/,
  );
  assert.deepEqual(d.state.doc, before);
});

test("a failing op mid-batch leaves the doc untouched (atomic)", async () => {
  const d = fresh();
  const before = structuredClone(d.state.doc);
  await assert.rejects(
    d.run([
      { op: "add_note", params: { text: "bring snacks" } },
      { op: "vote", params: { nomination_ids: ["n99"] } },
    ]),
    /Operation 2 \(vote\): No nomination with id n99/,
  );
  assert.deepEqual(d.state.doc, before);
});

test("edits need an identity; join creates one and returns a personal token", async () => {
  const d = fresh();
  await assert.rejects(d.run([{ op: "vote", params: { nomination_ids: ["n1"] } }], null), /needs to know who/);
  await assert.rejects(d.run([{ op: "join", params: { name: "dane" } }], null), /already in this document/);
  const out = await d.run(
    [
      { op: "join", params: { name: "Priya" } },
      { op: "set_availability", params: { available_dates: ["2026-12-03"] } },
    ],
    null,
  );
  assert.equal(out.joined.name, "Priya");
  assert.ok(out.joined.token.length >= 16);
  const opt = d.state.doc.fields.date_options[0];
  assert.deepEqual(opt.available, [out.joined.pid]);
});

test("enrichment fills poster, trailer, overview", async () => {
  const d = fresh();
  const out = await d.run([{ op: "nominate", params: { movies: [{ tmdb_id: 949 }] } }]);
  const applyFn = await movieNight.enrich(out.enrich[0], env);
  const doc = structuredClone(d.state.doc);
  applyEnrichment(doc, applyFn);
  const n = doc.fields.nominations[0];
  assert.equal(n.status, "ready");
  assert.equal(n.movie.title, "Heat");
  assert.equal(n.movie.runtime, 170);
  assert.equal(n.movie.poster_url, "https://image.tmdb.org/t/p/w500/heat.jpg");
  assert.equal(n.movie.trailer_url, "https://www.youtube.com/watch?v=trailer949", "prefers official Trailer over Teaser");
  assert.deepEqual(n.movie.directors, ["Director of Heat"], "directors from credits");
  assert.equal(n.movie.cast.length, 5, "top 5 cast");
  assert.equal(n.movie.rating, 7.8);
  assert.equal(n.movie.tagline, "The Heat tagline.");
  assert.notEqual(doc.activity.at(-1).name, "MovieBunch", "details appear without an activity line");
});

test("enrichment failure marks the item instead of throwing", async () => {
  const d = fresh();
  const out = await d.run([{ op: "nominate", params: { movies: [{ tmdb_id: 424242 }] } }]);
  const applyFn = await movieNight.enrich(out.enrich[0], env);
  const doc = structuredClone(d.state.doc);
  applyEnrichment(doc, applyFn);
  assert.equal(doc.fields.nominations[0].status, "error");
});

test("view ranks movies by votes and dates by availability; markdown has ids and today", async () => {
  const d = fresh();
  await d.run([{ op: "nominate", params: { movies: [{ tmdb_id: 949 }, { tmdb_id: 603 }] } }]);
  const p = await d.run([{ op: "join", params: { name: "Priya" } }, { op: "vote", params: { nomination_ids: ["n2"] } }], null);
  await d.run([{ op: "set_availability", params: { available_dates: ["2026-12-04"] } }], p.joined.token);
  await d.run([{ op: "set_availability", params: { available_dates: ["2026-12-04", "2026-12-02"] } }]);
  const pub = publicDoc(d.state.doc);
  assert.equal(pub.view.leaderboard[0].id, "n2");
  assert.equal(pub.view.best_dates[0].date, "2026-12-04");
  assert.equal(pub.view.best_dates[0].everyone, true);
  const md = markdownOf(d.state.doc, { url: "https://moviebunch.com/a/b" });
  assert.match(md, /\[n2\]/);
  assert.match(md, /today is \w+day \d{4}-\d{2}-\d{2}/);
  assert.match(md, /moviebunch\.com\/mcp/);
});

test("public doc never leaks tokens", () => {
  const { doc, secrets, creatorToken } = createDoc({ type: "movie-night", creatorName: "Dane" });
  const text = JSON.stringify(publicDoc(doc));
  assert.ok(!text.includes(creatorToken));
  assert.ok(Object.keys(secrets.tokens).length === 1);
  assert.ok(calls.length >= 0);
});

test("system lines stored by older versions are not sent to viewers", () => {
  const { doc } = createDoc({ type: "movie-night", creatorName: "Dane" });
  doc.activity.push({ at: new Date().toISOString(), name: "asbard", via: "system", agent: null, summary: "filled in details for Heat" });
  assert.ok(!JSON.stringify(publicDoc(doc)).includes("asbard"));
});
