// Guided picks: presets end to end, tiebreakers, secrecy, guards.
import test from "node:test";
import assert from "node:assert/strict";
import { createDoc, runOperations, publicDoc, markdownOf } from "../src/engine.js";
import { installFakeTmdb } from "./helpers.js";

installFakeTmdb();
const env = { TMDB_TOKEN: "x".repeat(40) };
const IDS = { heat: 949, inception: 27205, matrix: 603, prestige: 1124, tdk: 155, heat72: 11000 };

// A board with people; returns helpers to act as each of them.
async function board(names = ["Dane", "Priya"]) {
  const { doc, secrets, creatorToken } = createDoc({ type: "movie-night", creatorName: names[0] });
  let state = { doc, secrets };
  const tokens = { [names[0]]: creatorToken };
  const run = async (who, ops) => {
    const out = await runOperations(() => state, ops, { token: tokens[who] ?? null, via: "web", env });
    state = { doc: out.doc, secrets: out.secrets };
    if (out.joined) tokens[out.joined.name] = out.joined.token;
    return out;
  };
  for (const n of names.slice(1)) await run(null, [{ op: "join", params: { name: n } }]);
  const pidOf = (name) => Object.entries(state.doc.participants).find(([, p]) => p.name === name)[0];
  const view = (who) => publicDoc(state.doc, { actor: who ? { pid: pidOf(who), name: who } : null });
  const nomId = (tmdb) => state.doc.fields.nominations.find((n) => n.tmdb_id === tmdb).id;
  return { run, view, pidOf, nomId, get doc() { return state.doc; } };
}

const nominate = (tmdb) => ({ op: "nominate", params: { movies: [{ tmdb_id: tmdb }] } });

test("swipe preset: a couple suggests, swipes, and a single match wins", async () => {
  const b = await board(["Dane", "Ana"]);
  await b.run("Dane", [{ op: "start_guided_pick", params: { preset: "swipe" } }]);
  await assert.rejects(
    b.run("Dane", [{ op: "nominate", params: { movies: [949, 27205, 603, 1124, 155, 11000].map((tmdb_id) => ({ tmdb_id })) } }]),
    /allows 2 suggestions each; you have 2 left/,
  );
  await b.run("Dane", [nominate(IDS.heat), nominate(IDS.inception)]);
  await assert.rejects(b.run("Dane", [nominate(IDS.tdk)]), /already finished/, "exactly 2: a third is refused");
  await b.run("Ana", [nominate(IDS.matrix), nominate(IDS.prestige)]);
  assert.equal(b.doc.fields.process.stages[b.doc.fields.process.current].type, "swipe", "2 each moves straight on");
  assert.ok(b.doc.fields.nominations.every((n) => n.votes.length === 0), "movies in the pot aren't votes");

  await assert.rejects(b.run("Dane", [{ op: "swipe", params: { swipes: [{ nomination_id: b.nomId(IDS.heat), like: true }] } }]), /your own suggestion/);
  const danes = b.view("Dane").fields.process.step;
  assert.deepEqual(danes.to_swipe.sort(), [b.nomId(IDS.matrix), b.nomId(IDS.prestige)].sort(), "you swipe only on the other person's");

  await b.run("Dane", [{ op: "swipe", params: { swipes: [{ nomination_id: b.nomId(IDS.matrix), like: true }, { nomination_id: b.nomId(IDS.prestige), like: false }] } }]);
  await b.run("Ana", [{ op: "swipe", params: { swipes: [{ nomination_id: b.nomId(IDS.heat), like: false }, { nomination_id: b.nomId(IDS.inception), like: false }] } }]);
  const p = b.doc.fields.process;
  assert.equal(p.status, "done");
  assert.equal(p.result.nomination_id, b.nomId(IDS.matrix));
  assert.equal(b.doc.fields.decision.nomination_id, b.nomId(IDS.matrix), "the result becomes the board's pick");
  assert.ok(markdownOf(b.doc).includes("Picked: The Matrix"));
});

test("swipe preset: several matches are settled by a draw; swipes are private", async () => {
  const b = await board(["Dane", "Ana"]);
  await b.run("Dane", [{ op: "start_guided_pick", params: { preset: "swipe" } }]);
  await assert.rejects(b.run("Dane", [nominate(IDS.heat), { op: "finish_nominating", params: {} }]), /exactly 2 movies here; you have 1 more/);
  await b.run("Dane", [{ op: "end_guided_pick", params: {} }]);
  await b.run("Dane", [{ op: "start_guided_pick", params: { stages: [{ type: "nominate", per_person: 1 }, { type: "swipe" }, { type: "pick" }] } }]);
  await b.run("Dane", [nominate(IDS.heat)]);
  await b.run("Ana", [nominate(IDS.matrix)]);
  await b.run("Dane", [{ op: "swipe", params: { swipes: [{ nomination_id: b.nomId(IDS.matrix), like: true }] } }]);
  const anaSees = JSON.stringify(b.view("Ana").fields.process);
  assert.ok(!anaSees.includes('"like"') && !anaSees.includes(`"${b.nomId(IDS.matrix)}":true`), "Ana can't see Dane's swipes");
  await b.run("Ana", [{ op: "swipe", params: { swipes: [{ nomination_id: b.nomId(IDS.heat), like: true }] } }]);
  const p = b.doc.fields.process;
  assert.equal(p.status, "done");
  assert.ok([b.nomId(IDS.heat), b.nomId(IDS.matrix)].includes(p.result.nomination_id));
  assert.match(p.result.how, /random/);
});

test("the egger: take turns cutting until one is left", async () => {
  const b = await board(["Dane", "Priya", "Sam"]);
  await b.run("Dane", [{ op: "start_guided_pick", params: { preset: "egger" } }]);
  await b.run("Dane", [nominate(IDS.heat)]);
  await b.run("Priya", [nominate(IDS.matrix)]);
  await b.run("Sam", [nominate(IDS.prestige)]);
  let step = b.view("Dane").fields.process.step;
  assert.equal(step.type, "eliminate");
  const names = Object.fromEntries(Object.entries(b.doc.participants).map(([pid, p]) => [pid, p.name]));
  const first = names[step.turn];
  const notFirst = ["Dane", "Priya", "Sam"].find((n) => n !== first);
  await assert.rejects(b.run(notFirst, [{ op: "eliminate", params: { nomination_id: b.nomId(IDS.heat) } }]), new RegExp(`It's ${first}'s turn`));
  await b.run(first, [{ op: "eliminate", params: { nomination_id: b.nomId(IDS.heat) } }]);
  step = b.view("Dane").fields.process.step;
  assert.equal(step.cuts[0].pid, b.pidOf(first), "cuts are public in the Egger");
  await b.run(names[step.turn], [{ op: "eliminate", params: { nomination_id: b.nomId(IDS.matrix) } }]);
  const p = b.doc.fields.process;
  assert.equal(p.status, "done");
  assert.equal(p.result.nomination_id, b.nomId(IDS.prestige));
  assert.ok(b.doc.activity.some((a) => a.summary === "cut Heat"));
});

test("written slips: anonymous nominations, secret vetoes, vetoers sit out, vetoers break the tie", async () => {
  const people = ["Dane", "Priya", "Sam", "Alex", "Jo"];
  const b = await board(people);
  await b.run("Dane", [{ op: "start_guided_pick", params: { preset: "slips" } }]);
  const movie = { Dane: IDS.heat, Priya: IDS.inception, Sam: IDS.matrix, Alex: IDS.prestige, Jo: IDS.tdk };

  await b.run("Dane", [nominate(movie.Dane)]);
  // Secret while being collected: Priya can't see Dane's suggestion, and the feed doesn't name it.
  assert.equal(b.view("Priya").fields.nominations.length, 0);
  assert.equal(b.view("Dane").fields.nominations.length, 1);
  assert.equal(b.doc.activity.at(-1).summary, "turned in a suggestion");
  assert.ok(!markdownOf(b.doc).includes("Heat"), "agents without a personal link can't see it either");
  for (const n of people.slice(1)) await b.run(n, [nominate(movie[n])]);

  // Announced: everyone sees all five, but never who suggested which.
  const priyaView = b.view("Priya");
  assert.equal(priyaView.fields.nominations.length, 5);
  assert.ok(priyaView.fields.nominations.every((n) => n.by === null && n.votes.length === 0));
  assert.equal(priyaView.fields.process.step.type, "veto");

  await b.run("Dane", [{ op: "veto", params: { nomination_id: b.nomId(movie.Sam) } }]);
  for (const n of ["Priya", "Sam", "Alex", "Jo"]) {
    if (n === "Jo") assert.ok(!JSON.stringify(b.view("Priya")).includes('"slips":'), "slip contents stay secret");
    await b.run(n, [{ op: "veto", params: { abstain: true } }]);
  }
  let p = b.doc.fields.process;
  assert.ok(!p.candidates.includes(b.nomId(movie.Sam)), "vetoed movie is out");
  assert.match(p.history.at(-1).text, /Vetoed: \{movies\}/);
  assert.equal(b.view("Dane").fields.process.you.vetoed, true);
  assert.equal(b.view("Priya").fields.process.you.vetoed, false);
  assert.ok(!JSON.stringify(b.view("Priya").fields.process).includes('"vetoers":'), "who vetoed stays secret");
  assert.equal(b.view("Priya").fields.process.step.voters, 4, "vote step shows counts, not names");

  await assert.rejects(b.run("Dane", [{ op: "rank_vote", params: { ranking: [b.nomId(movie.Dane), b.nomId(movie.Priya)] } }]), /sit out this vote/);
  await assert.rejects(b.run("Priya", [{ op: "rank_vote", params: { ranking: [b.nomId(movie.Dane)] } }]), /Rank 2 movies/);
  await assert.rejects(b.run("Priya", [{ op: "rank_vote", params: { ranking: [b.nomId(movie.Sam), b.nomId(movie.Dane)] } }]), /isn't one of the movies still in/);

  // Four-way tie on points (3 each) and on second choices (1 each) → the one vetoer breaks it.
  const A = b.nomId(movie.Dane), B = b.nomId(movie.Priya), D = b.nomId(movie.Alex), E = b.nomId(movie.Jo);
  await b.run("Priya", [{ op: "rank_vote", params: { ranking: [A, B] } }]);
  assert.ok(!JSON.stringify(b.view("Sam").fields.process).includes(`["${A}","${B}"]`), "ballots stay secret");
  await b.run("Sam", [{ op: "rank_vote", params: { ranking: [B, A] } }]);
  await b.run("Alex", [{ op: "rank_vote", params: { ranking: [D, E] } }]);
  await b.run("Jo", [{ op: "rank_vote", params: { ranking: [E, D] } }]);
  p = b.doc.fields.process;
  assert.equal(p.status, "running");
  const runoff = b.view("Dane").fields.process.step;
  assert.equal(runoff.type, "runoff");
  assert.equal(runoff.you_vote, true);
  assert.equal(b.view("Priya").fields.process.step.you_vote, false);
  await assert.rejects(b.run("Priya", [{ op: "runoff_vote", params: { nomination_id: A } }]), /not one of the tie-breaking voters/);
  await b.run("Dane", [{ op: "runoff_vote", params: { nomination_id: E } }]);
  p = b.doc.fields.process;
  assert.equal(p.status, "done");
  assert.equal(p.result.nomination_id, E);
  assert.equal(p.result.how, "the vetoers' tie-breaking vote");
  assert.ok(p.history.some((h) => h.text === "Points: {scores}." && h.scores.every((r) => r.n === 3)));
  assert.ok(b.doc.activity.every((a) => !/Heat|Inception|Matrix|Prestige|Dark Knight/.test(a.summary)), "the feed never names a secret pick");
});

test("custom process: single-choice vote where voters who backed neither tied movie break the tie", async () => {
  const b = await board(["Dane", "Priya", "Sam", "Alex", "Jo"]);
  await b.run("Dane", [nominate(IDS.heat), nominate(IDS.matrix)]);
  await b.run("Priya", [nominate(IDS.prestige)]);
  await b.run("Dane", [
    {
      op: "start_guided_pick",
      params: { name: "Quick vote", stages: [{ type: "vote", points: [1], tiebreakers: ["non_supporters_runoff"] }] },
    },
  ]);
  const p0 = b.doc.fields.process;
  assert.match(p0.rules, /Everyone votes in secret: 1st choice 1 point/);
  const [A, B, C] = [b.nomId(IDS.heat), b.nomId(IDS.matrix), b.nomId(IDS.prestige)];
  await b.run("Dane", [{ op: "rank_vote", params: { ranking: [A] } }]);
  await b.run("Priya", [{ op: "rank_vote", params: { ranking: [A] } }]);
  await b.run("Sam", [{ op: "rank_vote", params: { ranking: [B] } }]);
  await b.run("Alex", [{ op: "rank_vote", params: { ranking: [B] } }]);
  await b.run("Jo", [{ op: "rank_vote", params: { ranking: [C] } }]);
  assert.equal(b.view("Jo").fields.process.step.you_vote, true, "Jo backed neither Heat nor The Matrix");
  await b.run("Jo", [{ op: "runoff_vote", params: { nomination_id: B } }]);
  assert.equal(b.doc.fields.process.result.nomination_id, B);
});

test("a full tie with no runoff voters falls through to a random draw", async () => {
  const b = await board(["Dane", "Priya", "Sam", "Alex"]);
  await b.run("Dane", [{ op: "start_guided_pick", params: { preset: "slips" } }]);
  const ms = { Dane: IDS.heat, Priya: IDS.inception, Sam: IDS.matrix, Alex: IDS.prestige };
  for (const [n, m] of Object.entries(ms)) await b.run(n, [nominate(m)]);
  for (const n of Object.keys(ms)) await b.run(n, [{ op: "veto", params: { abstain: true } }]);
  const [A, B, C, D] = Object.values(ms).map(b.nomId);
  await b.run("Dane", [{ op: "rank_vote", params: { ranking: [A, B] } }]);
  await b.run("Priya", [{ op: "rank_vote", params: { ranking: [B, A] } }]);
  await b.run("Sam", [{ op: "rank_vote", params: { ranking: [C, D] } }]);
  await b.run("Alex", [{ op: "rank_vote", params: { ranking: [D, C] } }]);
  const p = b.doc.fields.process;
  assert.equal(p.status, "done");
  assert.equal(p.result.how, "drawn at random from a tie");
});

test("skip ahead: missing swipes count as no; end keeps the pick; guards protect a running pick", async () => {
  const b = await board(["Dane", "Ana"]);
  await b.run("Dane", [nominate(IDS.heat)]);
  await b.run("Ana", [nominate(IDS.matrix)]);
  await b.run("Dane", [{ op: "start_guided_pick", params: { stages: [{ type: "swipe", skip_own: false }] } }]);
  await assert.rejects(b.run("Ana", [{ op: "start_guided_pick", params: { preset: "egger" } }]), /already open/);
  await assert.rejects(b.run("Ana", [{ op: "decide", params: { nomination_id: b.nomId(IDS.heat) } }]), /guided pick is choosing/);
  await assert.rejects(b.run("Ana", [{ op: "withdraw_nomination", params: { nomination_id: b.nomId(IDS.heat) } }]), /part of the guided pick/);
  await b.run("Dane", [{ op: "swipe", params: { swipes: [{ nomination_id: b.nomId(IDS.heat), like: true }, { nomination_id: b.nomId(IDS.matrix), like: false }] } }]);
  await b.run("Dane", [{ op: "advance_guided_pick", params: {} }]);
  const p = b.doc.fields.process;
  assert.equal(p.status, "done");
  assert.equal(p.result.nomination_id, b.nomId(IDS.heat), "Ana's missing swipes count as no; Heat has the most right swipes");
  await b.run("Ana", [{ op: "end_guided_pick", params: {} }]);
  assert.equal(b.doc.fields.process, null);
  assert.equal(b.doc.fields.decision.nomination_id, b.nomId(IDS.heat));
});

test("bad custom processes get clear errors; boards from before guided picks still work", async () => {
  const b = await board(["Dane"]);
  await assert.rejects(b.run("Dane", [{ op: "start_guided_pick", params: { stages: [{ type: "vote" }] } }]), /no movies on the board/);
  await assert.rejects(b.run("Dane", [{ op: "start_guided_pick", params: { stages: [{ type: "vote", points: [1, 2] }] } }]), /highest to lowest/);
  await assert.rejects(b.run("Dane", [{ op: "start_guided_pick", params: { stages: [{ type: "dance" }] } }]), /must be one of/);
  await assert.rejects(b.run("Dane", [{ op: "start_guided_pick", params: { preset: "egger", attendees: ["Zed"] } }]), /Not on this board: Zed/);
  await assert.rejects(b.run("Dane", [{ op: "swipe", params: { swipes: [{ nomination_id: "n1", like: true }] } }]), /No guided pick is running/);

  const old = await board(["Dane"]);
  delete old.doc.fields.process; // a board saved before this feature existed
  assert.equal(old.view("Dane").fields.process, undefined);
  await old.run("Dane", [{ op: "start_guided_pick", params: { preset: "egger" } }]);
  assert.equal(old.doc.fields.process.status, "running");
});

test("party lobby: friends who join become players; begin locks the group; latecomers watch", async () => {
  const b = await board(["Dane"]);
  await b.run("Dane", [{ op: "start_guided_pick", params: { preset: "egger", lobby: true } }]);
  assert.equal(b.doc.fields.process.status, "lobby");
  assert.equal(b.view("Dane").fields.process.step.type, "lobby");
  await b.run("Dane", [nominate(IDS.heat)]); // the Egger's suggest step is open during the lobby: this goes in the pot
  assert.equal(b.view("Dane").fields.process.step.yours.length, 1);
  await assert.rejects(b.run("Dane", [{ op: "advance_guided_pick", params: {} }]), /hasn't begun yet/);
  await b.run(null, [{ op: "join", params: { name: "Priya" } }]);
  await b.run(null, [{ op: "join", params: { name: "Sam" } }]);
  assert.deepEqual(b.doc.fields.process.attendees.map((pid) => b.doc.participants[pid].name), ["Dane", "Priya", "Sam"]);
  assert.match(markdownOf(b.doc), /lobby is open\. Players so far: Dane, Priya, Sam/);
  await b.run("Priya", [{ op: "begin_guided_pick", params: {} }]);
  assert.equal(b.doc.fields.process.status, "running");
  assert.match(b.doc.fields.process.history[0].text, /Started with 3 people: Dane, Priya, Sam/);
  await assert.rejects(b.run("Dane", [{ op: "begin_guided_pick", params: {} }]), /already begun/);
  await b.run(null, [{ op: "join", params: { name: "Late Larry" } }]);
  assert.equal(b.view("Late Larry").fields.process.you.taking_part, true, "the pot is still open: a latecomer still plays");
  assert.equal(b.doc.fields.process.attendees.length, 4);
});

test("swipe match party: movies go in the pot from the lobby, and the steps carry on from there", async () => {
  const b = await board(["Dane"]);
  await b.run("Dane", [{ op: "start_guided_pick", params: { preset: "swipe", lobby: true } }]);
  await b.run("Dane", [nominate(IDS.heat), nominate(IDS.inception)]);
  await b.run(null, [{ op: "join", params: { name: "Priya" } }]);
  await b.run("Priya", [nominate(IDS.matrix)]);
  const lobby = b.view("Priya").fields.process;
  assert.equal(lobby.status, "lobby");
  assert.deepEqual(lobby.step.done, [b.pidOf("Dane")]);
  assert.equal(lobby.step.per_person, 2);
  assert.equal(lobby.step.yours.length, 1);
  await b.run("Dane", [{ op: "begin_guided_pick", params: {} }]);
  assert.equal(b.doc.fields.process.stages[b.doc.fields.process.current].type, "nominate", "Priya still owes one movie");
  await b.run("Priya", [nominate(IDS.prestige)]);
  const p = b.doc.fields.process;
  assert.equal(p.stages[p.current].type, "swipe");
  assert.equal(p.candidates.length, 4, "all four movies are in the pot, including the ones added in the lobby");
  assert.deepEqual(b.view("Dane").fields.process.step.to_swipe.sort(), [b.nomId(IDS.matrix), b.nomId(IDS.prestige)].sort(), "you swipe on everyone else's");
});

test("swipe match: can't start alone; a friend who taps the link while the pot is open still plays; after that, they watch", async () => {
  const b = await board(["Dane"]);
  await b.run("Dane", [{ op: "start_guided_pick", params: { preset: "swipe", lobby: true } }]);
  await b.run("Dane", [nominate(IDS.heat), nominate(IDS.inception)]);
  await assert.rejects(b.run("Dane", [{ op: "begin_guided_pick", params: {} }]), /needs at least 2 people\. Send the party link/);
  assert.equal(b.doc.fields.process.status, "lobby", "still open; nothing was picked");
  assert.equal(b.doc.fields.decision, null);
  assert.equal(b.view("Dane").fields.process.min_people, 2);
  await b.run(null, [{ op: "join", params: { name: "Priya" } }]);
  await b.run("Dane", [{ op: "begin_guided_pick", params: {} }]); // Priya hasn't added hers yet
  await b.run(null, [{ op: "join", params: { name: "Sam" } }]);
  assert.equal(b.view("Sam").fields.process.can_join, true);
  assert.equal(b.view("Sam").fields.process.you.taking_part, true, "joined while the pot is open: plays");
  await b.run("Priya", [nominate(IDS.matrix), nominate(IDS.prestige)]);
  assert.equal(b.doc.fields.process.stages[b.doc.fields.process.current].type, "nominate", "waits for Sam's 2");
  await b.run("Sam", [nominate(IDS.tdk), nominate(IDS.heat72)]);
  const p = b.doc.fields.process;
  assert.equal(p.stages[p.current].type, "swipe");
  assert.equal(p.candidates.length, 6);
  await b.run(null, [{ op: "join", params: { name: "Late Larry" } }]);
  assert.equal(b.view("Late Larry").fields.process.you.taking_part, false, "joined after swiping began: watching");
  assert.equal(b.view("Late Larry").fields.process.can_join, false);
  await assert.rejects(b.run("Dane", [{ op: "start_guided_pick", params: { preset: "swipe" } }]), /already open/);
});
