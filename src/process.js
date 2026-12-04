// Guided picks: optional step-by-step processes for choosing the movie.
//
// A process is a list of steps built from a few kinds:
//   nominate  — each attendee suggests up to N movies (optionally anonymous)
//   swipe     — everyone swipes yes/no on the candidates (Tinder style); unanimous yes = a match
//   eliminate — take turns cutting the movie you least want, until one is left
//   veto      — everyone turns in one secret veto slip (or a blank one)
//   vote      — secret ranked ballot with points per rank, plus a chain of tiebreakers
//   pick      — draw at random (or take the most approval votes)
// Presets (swipe, egger, slips) are just lists of steps; a custom process is any list an agent builds.
//
// State lives in doc.fields.process. All functions here mutate the doc copy handed to an
// operation's apply(), so a failed operation changes nothing. Secret parts (who suggested what,
// slips, ballots, swipes) are stripped per viewer by publicProcess()/redactFields().

import { UserError, randomId } from "./util.js";

export const STEP_LABELS = { nominate: "Suggest", swipe: "Swipe", eliminate: "Cut", veto: "Veto", vote: "Vote", pick: "Draw" };
export const TIEBREAKERS = ["most_second_choice", "vetoers_runoff", "non_supporters_runoff", "random"];

export const STAGE_SCHEMA = {
  type: "object",
  required: ["type"],
  additionalProperties: false,
  properties: {
    type: { type: "string", enum: Object.keys(STEP_LABELS) },
    label: { type: "string", maxLength: 40 },
    per_person: { type: "integer", description: "nominate: suggestions per person (1–10)" },
    exact: { type: "boolean", description: "nominate: everyone must add exactly per_person movies (no finishing early)" },
    anonymous: { type: "boolean", description: "nominate/eliminate: hide who suggested or cut what" },
    include_existing: { type: "boolean", description: "nominate: also keep movies already on the board" },
    skip_own: { type: "boolean", description: "swipe: don't swipe on your own suggestions (default true)" },
    allow_abstain: { type: "boolean", description: "veto: allow a blank slip (default true)" },
    vetoers_lose_vote: { type: "boolean", description: "veto: anyone who vetoes can't vote in the next vote step" },
    points: { type: "array", minItems: 1, maxItems: 5, items: { type: "integer" }, description: "vote: points for 1st, 2nd… choice, e.g. [2, 1]" },
    eligible: { type: "string", enum: ["everyone", "non_vetoers"], description: "vote: who may vote" },
    tiebreakers: { type: "array", maxItems: 4, items: { type: "string", enum: TIEBREAKERS }, description: "vote: applied in order; a random draw is always last" },
    order: { type: "string", enum: ["random", "join"], description: "eliminate: turn order" },
    method: { type: "string", enum: ["random", "most_votes"], description: "pick: random draw, or the most approval votes on the board" },
  },
};

export const PRESETS = {
  swipe: {
    name: "Swipe match",
    blurb: "Everyone adds 2 movies to the pot, then swipes yes or no on everyone else's. A movie everyone likes is a match.",
    rules: [
      "Everyone adds 2 movies to the pot.",
      "Then everyone swipes on every movie in the pot except their own: right for yes, left for no. Your own 2 already count as a yes.",
      "A movie everyone said yes to is a match. One match wins; if there are several, one is drawn at random.",
      "No match? The movie with the most yeses wins (ties drawn at random).",
    ].join("\n"),
    stages: [{ type: "nominate", per_person: 2, exact: true }, { type: "swipe", skip_own: true }, { type: "pick", method: "random" }],
    min_people: 2, // alone, every movie would be your own "yes" and one would win straight away
  },
  egger: {
    name: "The Egger",
    blurb: "Everyone suggests one movie, then you take turns cutting the one you least want to watch until one is left.",
    rules: [
      "Everyone suggests one movie.",
      "Take turns, in a random order, cutting the movie you least want to watch.",
      "Keep going around until one movie is left. That's the pick.",
    ].join("\n"),
    stages: [{ type: "nominate", per_person: 1 }, { type: "eliminate", order: "random" }],
  },
  slips: {
    name: "Written slips",
    blurb: "Anonymous nominations, one secret veto each, then a 2-1 points vote with tiebreakers.",
    rules: [
      "All nominations, vetoes and votes are anonymous. No discussion of nominees or strategy while selection is underway.",
      "Each attendee nominates one movie.",
      "The nominees are announced with neutral information (poster, blurb).",
      "Veto round: each attendee turns in one slip, either one movie to veto or a blank slip. Vetoed movies are removed. Anyone who vetoes sits out the vote.",
      "Voting round: everyone who didn't veto ranks two movies. First choice gets 2 points, second choice 1. Most points wins.",
      "Tiebreakers: most second-choice votes; then those who vetoed cast a tie-breaking vote; then voters who backed neither tied movie cast a tie-breaking vote.",
    ].join("\n"),
    stages: [
      { type: "nominate", per_person: 1, anonymous: true },
      { type: "veto", allow_abstain: true, vetoers_lose_vote: true },
      { type: "vote", points: [2, 1], eligible: "non_vetoers", tiebreakers: ["most_second_choice", "vetoers_runoff", "non_supporters_runoff"] },
    ],
  },
};

// ---------- setup ----------

function clampInt(n, lo, hi) {
  return Math.max(lo, Math.min(hi, Math.round(Number(n) || lo)));
}

export function normalizeStage(raw) {
  const s = { type: raw.type, label: raw.label || STEP_LABELS[raw.type] };
  switch (raw.type) {
    case "nominate":
      s.per_person = clampInt(raw.per_person ?? 1, 1, 10);
      s.exact = !!raw.exact;
      s.anonymous = !!raw.anonymous;
      s.include_existing = !!raw.include_existing;
      break;
    case "swipe":
      s.skip_own = raw.skip_own ?? true;
      break;
    case "eliminate":
      s.order = raw.order || "random";
      s.anonymous = !!raw.anonymous;
      break;
    case "veto":
      s.allow_abstain = raw.allow_abstain ?? true;
      s.vetoers_lose_vote = !!raw.vetoers_lose_vote;
      break;
    case "vote": {
      const pts = (raw.points?.length ? raw.points : [1]).map((n) => clampInt(n, 0, 10));
      if (pts.some((p, i) => i > 0 && p > pts[i - 1])) throw new UserError("vote.points must go from highest to lowest, like [2, 1].");
      if (pts[0] === 0) throw new UserError("vote.points: the first choice must be worth at least 1 point.");
      s.points = pts;
      s.eligible = raw.eligible || "everyone";
      const tb = (raw.tiebreakers || []).filter((t, i, a) => TIEBREAKERS.includes(t) && a.indexOf(t) === i);
      if (!tb.includes("random")) tb.push("random");
      s.tiebreakers = tb;
      break;
    }
    case "pick":
      s.method = raw.method || "random";
      break;
  }
  return s;
}

// Plain-language rules for a custom process when the agent didn't supply its own wording.
export function describeStages(stages) {
  return stages
    .map((s) => {
      switch (s.type) {
        case "nominate":
          return `${s.anonymous ? "Anonymously, everyone" : "Everyone"} suggests ${s.per_person === 1 ? "one movie" : `${s.exact ? "" : "up to "}${s.per_person} movies`}.`;
        case "swipe":
          return `Everyone swipes right or left on ${s.skip_own ? "everyone else's" : "every"} suggestion. Movies everyone says yes to (your own count as yes) are matches.`;
        case "eliminate":
          return "Take turns cutting the movie you least want to watch until one is left.";
        case "veto":
          return `Everyone turns in one secret veto slip${s.allow_abstain ? " (or a blank one)" : ""}. Vetoed movies are removed.${s.vetoers_lose_vote ? " Anyone who vetoes sits out the vote." : ""}`;
        case "vote":
          return `${s.eligible === "non_vetoers" ? "Everyone who didn't veto" : "Everyone"} votes in secret: ${s.points.map((p, i) => `${ordinal(i + 1)} choice ${p} point${p === 1 ? "" : "s"}`).join(", ")}. Most points wins.`;
        case "pick":
          return s.method === "most_votes" ? "The movie with the most votes on the board wins." : "One of the remaining movies is drawn at random.";
      }
      return "";
    })
    .join("\n");
}

export function ordinal(n) {
  return n + (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");
}

export function startProcess(doc, params, ctx) {
  const f = doc.fields;
  if (f.process?.status === "running" || f.process?.status === "lobby") throw new UserError("A guided pick is already open on this board. End it with end_guided_pick before starting another.");
  const base = params.preset ? PRESETS[params.preset] : null;
  if (params.preset && !base) throw new UserError(`Unknown preset "${params.preset}". Presets: ${Object.keys(PRESETS).join(", ")}; or pass your own stages.`);
  const raw = params.stages?.length ? params.stages : base?.stages;
  if (!raw?.length) throw new UserError("Give a preset (swipe, egger, slips) or your own list of stages.");
  const stages = raw.map(normalizeStage);

  let attendees = Object.keys(doc.participants);
  if (params.attendees?.length) {
    const byName = new Map(Object.entries(doc.participants).map(([pid, p]) => [p.name.toLowerCase(), pid]));
    const missing = params.attendees.filter((n) => !byName.has(n.trim().toLowerCase()));
    if (missing.length) {
      throw new UserError(`Not on this board: ${missing.join(", ")}. People here: ${Object.values(doc.participants).map((p) => p.name).join(", ")}.`);
    }
    attendees = [...new Set(params.attendees.map((n) => byName.get(n.trim().toLowerCase())))];
  }
  if (!attendees.length) throw new UserError("No one has joined this board yet.");
  const minPeople = Math.max(1, Math.min(20, Number(params.min_people ?? base?.min_people ?? 1) || 1));
  if (!params.lobby && attendees.length < minPeople) {
    throw new UserError(`${params.name || base?.name || "This guided pick"} needs at least ${minPeople} people taking part. Start it with lobby: true and begin once others have joined.`);
  }

  const existing = f.nominations.map((n) => n.id);
  const first = stages[0];
  const candidates = first.type === "nominate" ? (first.include_existing ? existing : []) : existing;
  if (first.type !== "nominate" && !candidates.length) {
    throw new UserError("There are no movies on the board to pick from. Suggest some first, or start the process with a nominate step.");
  }

  const id = randomId(8);
  f.process = {
    id,
    seed: id,
    preset: params.preset || "custom",
    name: params.name || base?.name || "Custom pick",
    rules: params.rules || base?.rules || describeStages(stages),
    // "lobby": people can still join (and become players) until someone begins it.
    status: params.lobby ? "lobby" : "running",
    started_by: ctx.actor?.pid ?? null,
    started_at: ctx.now,
    attendees,
    min_people: minPeople,
    stages,
    current: 0,
    candidates,
    suggested: {},
    vetoers: [],
    history: [],
    result: null,
    state: null,
  };
  if (f.decision) f.decision.nomination_id = null;
  if (params.lobby) return { summary: `opened a guided pick: ${f.process.name}. Waiting for people to join` };
  settle(doc, ctx.now);
  return { summary: `started a guided pick: ${f.process.name}` };
}

// Someone joined the board: while the lobby is open, they're in.
// People can join while the lobby is open, and also during a first suggest step (the pot is still open),
// so a friend who taps the link after the host started still gets to add their movies and swipe.
export function canJoin(p) {
  if (!p) return false;
  return p.status === "lobby" || (p.status === "running" && p.current === 0 && p.stages[0]?.type === "nominate");
}

export function addAttendee(doc, pid) {
  const p = doc.fields.process;
  if (canJoin(p) && !p.attendees.includes(pid)) p.attendees.push(pid);
}

const minPeopleOf = (p) => p.min_people ?? (p.preset === "swipe" ? 2 : 1);

export function beginProcess(doc, ctx) {
  const p = doc.fields.process;
  if (!p) throw new UserError("There's no guided pick on this board. Start one with start_guided_pick.");
  if (p.status !== "lobby") throw new UserError(p.status === "running" ? "The guided pick has already begun." : "This guided pick is finished.");
  if (ctx.actor?.pid && !p.attendees.includes(ctx.actor.pid)) p.attendees.push(ctx.actor.pid);
  const min = minPeopleOf(p);
  if (p.attendees.length < min) {
    throw new UserError(`${p.name} needs at least ${min} people. Send the party link to someone; once they've joined, start it.`);
  }
  p.status = "running";
  p.started_at = ctx.now;
  note(p, `Started with ${p.attendees.length} ${p.attendees.length === 1 ? "person" : "people"}: ${p.attendees.map((a) => doc.participants[a]?.name || "someone").join(", ")}.`);
  settle(doc, ctx.now);
  return { summary: `began the guided pick with ${p.attendees.length} ${p.attendees.length === 1 ? "person" : "people"}` };
}

export function endProcess(doc) {
  const p = doc.fields.process;
  if (!p) throw new UserError("There's no guided pick on this board.");
  doc.fields.process = null;
  return { summary: p.status === "running" ? `ended the guided pick (${p.name})` : `closed the guided pick (${p.name})` };
}

export function advanceProcess(doc, now) {
  if (doc.fields.process?.status === "lobby") throw new UserError("The guided pick hasn't begun yet. Use begin_guided_pick once everyone has joined.");
  const p = running(doc);
  const st = p.stages[p.current];
  const before = p.current;
  if (st.type === "eliminate") {
    const pid = p.state.order[p.state.turn % p.state.order.length];
    note(p, `${doc.participants[pid]?.name || "Someone"}'s turn was skipped.`);
    p.state.turn += 1;
    settle(doc, now);
  } else {
    settle(doc, now, true);
  }
  return { summary: p.current !== before || p.status !== "running" ? `moved the guided pick past ${st.label.toLowerCase()}` : `skipped a turn in the guided pick` };
}

// ---------- the step loop ----------

function settle(doc, now, force = false) {
  const p = doc.fields.process;
  for (let guard = 0; p.status === "running" && guard < 30; guard++) {
    const st = p.stages[p.current];
    if (!st) return ranOut(doc, now);
    if (!p.state) {
      if (st.type !== "nominate" && p.candidates.length <= 1) return leftover(doc, now);
      p.state = HANDLERS[st.type].init(p, st, doc);
    }
    const outcome = HANDLERS[st.type].step(doc, p, st, force, now);
    force = false;
    if (outcome !== "next") return;
    p.current += 1;
    p.state = null;
  }
}

function ranOut(doc, now) {
  const p = doc.fields.process;
  if (p.candidates.length <= 1) return leftover(doc, now);
  const w = draw(p, p.candidates, "end");
  note(p, "No steps left, so {movies} was drawn at random from the rest.", [w]);
  finish(doc, w, "drawn at random", now);
}

function leftover(doc, now) {
  const p = doc.fields.process;
  if (p.candidates.length === 1) finish(doc, p.candidates[0], "the last movie left", now);
  else finish(doc, null, "No movies were left to pick from.", now);
}

function finish(doc, nominationId, how, now) {
  const p = doc.fields.process;
  p.status = "done";
  p.state = null;
  p.finished_at = now;
  p.result = nominationId ? { nomination_id: nominationId, how } : null;
  if (nominationId) {
    doc.fields.decision = { date: doc.fields.decision?.date ?? null, nomination_id: nominationId, by: null };
    note(p, `{movies} wins: ${how}.`, [nominationId]);
  } else {
    note(p, how);
  }
}

function note(p, text, ids = [], scores = null) {
  p.history.push(scores ? { text, ids, scores } : { text, ids });
}

// ---------- step handlers ----------

const HANDLERS = {
  nominate: {
    init: () => ({ subs: {}, done: [] }),
    step(doc, p, st, force, now) {
      if (!force && !p.attendees.every((pid) => p.state.done.includes(pid))) return "wait";
      const live = new Set(doc.fields.nominations.map((n) => n.id));
      const ids = [...new Set([...p.candidates, ...Object.values(p.state.subs).flat()])].filter((id) => live.has(id));
      for (const [pid, list] of Object.entries(p.state.subs)) p.suggested[pid] = [...new Set([...(p.suggested[pid] || []), ...list])];
      p.candidates = ids;
      if (!ids.length) {
        finish(doc, null, "Nobody suggested a movie.", now);
        return "done";
      }
      note(p, `${ids.length === 1 ? "One suggestion is" : `${ids.length} suggestions are`} in: {movies}.`, ids);
      return "next";
    },
  },

  swipe: {
    init: () => ({ swipes: {} }),
    step(doc, p, st, force, now) {
      const need = (pid) => swipeTargets(doc, p, st, pid);
      if (!force && !p.attendees.every((pid) => need(pid).every((id) => id in (p.state.swipes[pid] || {})))) return "wait";
      const tally = p.candidates.map((id) => {
        const swipers = p.attendees.filter((pid) => need(pid).includes(id));
        const yes = swipers.filter((pid) => p.state.swipes[pid]?.[id] === true).length;
        return { id, yes, match: swipers.length > 0 && yes === swipers.length };
      });
      const matches = tally.filter((t) => t.match).map((t) => t.id);
      if (matches.length) {
        p.candidates = matches;
        note(p, matches.length === 1 ? "It's a match: {movies}." : "Matches: {movies}.", matches);
        if (matches.length === 1) {
          finish(doc, matches[0], "everyone said yes", now);
          return "done";
        }
        return "next";
      }
      const max = Math.max(...tally.map((t) => t.yes));
      const top = max > 0 ? tally.filter((t) => t.yes === max).map((t) => t.id) : p.candidates;
      p.candidates = top;
      note(p, max > 0 ? "No match. Most right swipes: {movies}." : "No match, and no right swipes, so every movie stays in.", max > 0 ? top : []);
      if (top.length === 1) {
        finish(doc, top[0], "the most right swipes", now);
        return "done";
      }
      return "next";
    },
  },

  eliminate: {
    init: (p, st) => ({
      order: st.order === "random" ? shuffle(p.attendees, rng(`${p.seed}:order:${p.current}`)) : [...p.attendees],
      turn: 0,
      cuts: [],
    }),
    step(doc, p, st, force, now) {
      if (p.candidates.length > 1) return "wait";
      leftover(doc, now);
      return "done";
    },
  },

  veto: {
    init: () => ({ slips: {} }),
    step(doc, p, st, force, now) {
      if (!force && !p.attendees.every((pid) => pid in p.state.slips)) return "wait";
      const slips = p.state.slips;
      const vetoed = [...new Set(Object.values(slips).filter((id) => id && p.candidates.includes(id)))];
      p.vetoers = Object.keys(slips).filter((pid) => slips[pid]);
      if (vetoed.length && vetoed.length === p.candidates.length) {
        note(p, "Every movie was vetoed, so the vetoes cancel out and all stay in.");
      } else if (vetoed.length) {
        p.candidates = p.candidates.filter((id) => !vetoed.includes(id));
        note(p, `Vetoed: {movies}. ${p.candidates.length} left.`, vetoed);
      } else {
        note(p, "No vetoes.");
      }
      return "next";
    },
  },

  vote: {
    init(p, st) {
      let eligible = st.eligible === "non_vetoers" ? p.attendees.filter((pid) => !p.vetoers.includes(pid)) : [...p.attendees];
      if (!eligible.length) eligible = [...p.attendees];
      return { eligible, ballots: {}, runoff: null, tally: null };
    },
    step(doc, p, st, force, now) {
      const s = p.state;
      if (s.runoff) {
        const r = s.runoff;
        if (!force && !r.voters.every((pid) => pid in r.ballots)) return "wait";
        const counts = r.tied.map((id) => ({ id, n: Object.values(r.ballots).filter((b) => b === id).length }));
        const max = Math.max(...counts.map((c) => c.n));
        const narrowed = max > 0 ? counts.filter((c) => c.n === max).map((c) => c.id) : r.tied;
        note(p, `${r.label}: {scores}.`, [], counts.map((c) => ({ id: c.id, n: c.n, unit: "vote" })));
        s.runoff = null;
        if (narrowed.length === 1) {
          finish(doc, narrowed[0], r.how, now);
          return "done";
        }
        return breakTie(doc, p, st, narrowed, r.next, now);
      }
      if (!force && !s.eligible.every((pid) => pid in s.ballots)) return "wait";
      const score = Object.fromEntries(p.candidates.map((id) => [id, 0]));
      const byRank = Object.fromEntries(p.candidates.map((id) => [id, st.points.map(() => 0)]));
      for (const ranking of Object.values(s.ballots)) {
        ranking.forEach((id, i) => {
          if (id in score) {
            score[id] += st.points[i];
            byRank[id][i] += 1;
          }
        });
      }
      s.tally = { score, byRank };
      const rows = p.candidates.map((id) => ({ id, n: score[id], unit: "point" })).sort((a, b) => b.n - a.n);
      note(p, "Points: {scores}.", [], rows);
      const top = rows[0]?.n ?? 0;
      const tied = rows.filter((r) => r.n === top).map((r) => r.id);
      if (tied.length === 1) {
        finish(doc, tied[0], "the most points", now);
        return "done";
      }
      return breakTie(doc, p, st, tied, 0, now);
    },
  },

  pick: {
    init: () => ({}),
    step(doc, p, st, force, now) {
      let pool = p.candidates;
      if (st.method === "most_votes") {
        const votes = (id) => doc.fields.nominations.find((n) => n.id === id)?.votes.length || 0;
        const max = Math.max(...pool.map(votes));
        pool = pool.filter((id) => votes(id) === max);
      }
      const w = pool.length === 1 ? pool[0] : draw(p, pool, "pick");
      finish(doc, w, pool.length === 1 ? "the most votes" : "drawn at random", now);
      return "done";
    },
  },
};

// Tiebreakers run in order; a runoff pauses the step until its voters are in.
function breakTie(doc, p, st, tied, from, now) {
  const s = p.state;
  for (let i = from; i < st.tiebreakers.length; i++) {
    const tb = st.tiebreakers[i];
    if (tb === "most_second_choice") {
      if (st.points.length < 2 || !s.tally) continue;
      const seconds = (id) => s.tally.byRank[id]?.[1] || 0;
      const max = Math.max(...tied.map(seconds));
      const narrowed = tied.filter((id) => seconds(id) === max);
      if (narrowed.length === 1) {
        note(p, "Tie broken by most second-choice votes.");
        finish(doc, narrowed[0], "the most second-choice votes", now);
        return "done";
      }
      if (narrowed.length < tied.length) note(p, "Still tied after second-choice votes: {movies}.", narrowed);
      tied = narrowed;
      continue;
    }
    if (tb === "vetoers_runoff" || tb === "non_supporters_runoff") {
      const voters =
        tb === "vetoers_runoff"
          ? p.vetoers.filter((pid) => p.attendees.includes(pid))
          : Object.entries(s.ballots).filter(([, r]) => !r.some((id) => tied.includes(id))).map(([pid]) => pid);
      if (!voters.length) continue;
      const who = tb === "vetoers_runoff" ? "Those who used a veto" : "Voters who backed neither tied movie";
      s.runoff = {
        kind: tb,
        tied,
        voters,
        ballots: {},
        next: i + 1,
        label: tb === "vetoers_runoff" ? "Vetoers' tie-breaking vote" : "Tie-breaking vote",
        how: tb === "vetoers_runoff" ? "the vetoers' tie-breaking vote" : "the tie-breaking vote",
      };
      note(p, `{movies} are tied. ${who} now cast a tie-breaking vote.`, tied);
      return "wait";
    }
    if (tb === "random") {
      const w = draw(p, tied, `tie:${i}`);
      note(p, "{movies} was drawn at random from the tie.", [w]);
      finish(doc, w, "drawn at random from a tie", now);
      return "done";
    }
  }
  const w = draw(p, tied, "tie:end");
  finish(doc, w, "drawn at random from a tie", now);
  return "done";
}

// ---------- submissions (called by operations) ----------

export function running(doc) {
  const p = doc.fields.process;
  if (p?.status === "lobby") throw new UserError("The guided pick hasn't begun yet; people are still joining. Use begin_guided_pick to start it.");
  if (!p || p.status !== "running") throw new UserError("No guided pick is running on this board. Start one with start_guided_pick, or just vote and pick as usual.");
  return p;
}

function inStep(doc, type, pid) {
  const p = running(doc);
  const st = p.stages[p.current];
  if (st.type !== type) {
    throw new UserError(`The guided pick is on step ${p.current + 1} (${st.label}), not ${STEP_LABELS[type].toLowerCase()}. Use the operation for that step.`);
  }
  if (!pid) throw new UserError("This needs to know who you are. Use your personal link (with ?p=…), or join first.", 403);
  if (!p.attendees.includes(pid)) throw new UserError("You're not taking part in this guided pick; it started before you joined or without you.", 403);
  return { p, st };
}

function mustBeCandidate(p, id) {
  if (!p.candidates.includes(id)) throw new UserError(`${id} isn't one of the movies still in. Still in: ${p.candidates.join(", ") || "none"}.`);
}

// Before a nominate op applies: is this person allowed to add `count` more?
// The suggest step that's accepting movies right now: the running one, or — while the lobby is open —
// the first step, so people can add their movies to the pot as soon as they join.
function openNominateStep(doc) {
  const p = doc.fields.process;
  if (!p) return null;
  if (p.status === "running" && p.stages[p.current].type === "nominate") return { p, st: p.stages[p.current] };
  if (p.status === "lobby" && p.stages[0]?.type === "nominate") {
    p.state ||= HANDLERS.nominate.init(); // collected now, used when it begins
    return { p, st: p.stages[0] };
  }
  return null;
}

export function checkNominateQuota(doc, pid, count) {
  const open = openNominateStep(doc);
  if (!open) return false;
  const { p, st } = open;
  if (!pid || !p.attendees.includes(pid)) throw new UserError("You're not taking part in this guided pick, so you can't suggest for it.", 403);
  if (p.state.done.includes(pid)) throw new UserError("You've already finished suggesting for this step.");
  const have = p.state.subs[pid]?.length || 0;
  if (have + count > st.per_person) {
    throw new UserError(`This step allows ${st.per_person} suggestion${st.per_person === 1 ? "" : "s"} each; you have ${st.per_person - have} left.`);
  }
  return true;
}

export function recordNominations(doc, pid, ids, now) {
  const { p, st } = openNominateStep(doc);
  const list = (p.state.subs[pid] ||= []);
  for (const id of ids) if (!list.includes(id)) list.push(id);
  if (list.length >= st.per_person && !p.state.done.includes(pid)) p.state.done.push(pid);
  settle(doc, now);
  return st.anonymous;
}

export function finishNominating(doc, pid, now) {
  const open = openNominateStep(doc);
  if (!open) inStep(doc, "nominate", pid); // throws the right "not now" error
  const { p, st } = open;
  if (!pid || !p.attendees.includes(pid)) throw new UserError("You're not taking part in this guided pick.", 403);
  const have = p.state.subs[pid]?.length || 0;
  if (st.exact && have < st.per_person) {
    throw new UserError(`Everyone adds exactly ${st.per_person} movies here; you have ${st.per_person - have} more to add.`);
  }
  if (!p.state.done.includes(pid)) p.state.done.push(pid);
  settle(doc, now);
  return { summary: "finished suggesting" };
}

export function swipeTargets(doc, p, st, pid) {
  return p.candidates.filter((id) => !(st.skip_own && suggesterOf(doc, p, id) === pid));
}

function suggesterOf(doc, p, id) {
  for (const [pid, list] of Object.entries(p.suggested)) if (list.includes(id)) return pid;
  return doc.fields.nominations.find((n) => n.id === id)?.by ?? null;
}

export function recordSwipes(doc, pid, swipes, now) {
  const { p, st } = inStep(doc, "swipe", pid);
  const allowed = swipeTargets(doc, p, st, pid);
  const mine = (p.state.swipes[pid] ||= {});
  for (const s of swipes) {
    if (!allowed.includes(s.nomination_id)) {
      throw new UserError(
        p.candidates.includes(s.nomination_id) ? `${s.nomination_id} is your own suggestion; you don't swipe on those.` : `${s.nomination_id} isn't in this swipe round.`,
      );
    }
    mine[s.nomination_id] = !!s.like;
  }
  const left = allowed.filter((id) => !(id in mine)).length;
  settle(doc, now);
  return { summary: left ? "swiped on some movies" : "finished swiping" };
}

export function recordCut(doc, pid, id, now) {
  const { p, st } = inStep(doc, "eliminate", pid);
  const turnPid = p.state.order[p.state.turn % p.state.order.length];
  if (turnPid !== pid) throw new UserError(`It's ${doc.participants[turnPid]?.name || "someone else"}'s turn to cut a movie.`);
  mustBeCandidate(p, id);
  p.candidates = p.candidates.filter((x) => x !== id);
  p.state.cuts.push({ pid, nomination_id: id });
  p.state.turn += 1;
  const title = doc.fields.nominations.find((n) => n.id === id)?.movie.title || id;
  settle(doc, now);
  return { summary: st.anonymous ? "cut a movie" : `cut ${title}` };
}

export function recordVeto(doc, pid, id, now) {
  const { p, st } = inStep(doc, "veto", pid);
  if (id) mustBeCandidate(p, id);
  else if (!st.allow_abstain) throw new UserError("Blank slips aren't allowed in this process; veto one movie.");
  p.state.slips[pid] = id || null;
  settle(doc, now);
  return { summary: "turned in a veto slip" };
}

export function recordBallot(doc, pid, ranking, now) {
  const { p, st } = inStep(doc, "vote", pid);
  const s = p.state;
  if (s.runoff) throw new UserError("Voting is closed; there's a tie-breaking vote now. Use runoff_vote.");
  if (!s.eligible.includes(pid)) throw new UserError("You used a veto, so you sit out this vote.", 403);
  if (new Set(ranking).size !== ranking.length) throw new UserError("Each movie can appear only once on your ballot.");
  if (ranking.length > st.points.length) throw new UserError(`Rank at most ${st.points.length} movie${st.points.length === 1 ? "" : "s"}.`);
  const need = Math.min(st.points.length, p.candidates.length);
  if (ranking.length < need) throw new UserError(`Rank ${need} movie${need === 1 ? "" : "s"}: ${st.points.map((pt, i) => `${ordinal(i + 1)} choice (${pt} pt${pt === 1 ? "" : "s"})`).slice(0, need).join(", ")}.`);
  ranking.forEach((id) => mustBeCandidate(p, id));
  s.ballots[pid] = ranking;
  settle(doc, now);
  return { summary: "turned in a ballot" };
}

export function recordRunoff(doc, pid, id, now) {
  const { p } = inStep(doc, "vote", pid);
  const r = p.state.runoff;
  if (!r) throw new UserError("There's no tie-breaking vote right now.");
  if (!r.voters.includes(pid)) throw new UserError("You're not one of the tie-breaking voters this time.", 403);
  if (!r.tied.includes(id)) throw new UserError(`Choose one of the tied movies: ${r.tied.join(", ")}.`);
  r.ballots[pid] = id;
  settle(doc, now);
  return { summary: "cast a tie-breaking vote" };
}

// ---------- what each viewer may see ----------

export function isSecretNomination(p, id) {
  return !!p && p.stages.some((s) => s.type === "nominate" && s.anonymous) && Object.values(p.suggested).flat().concat(Object.values(p.state?.subs || {}).flat()).includes(id);
}

// Hide what this viewer shouldn't see: other people's anonymous suggestions while they're being
// collected, and who suggested an anonymous movie (ever).
export function redactNominations(fields, pid) {
  const p = fields.process;
  if (!p) return;
  const st = p.status === "running" ? p.stages[p.current] : p.status === "lobby" ? p.stages[0] : null;
  if (st?.type === "nominate" && st.anonymous && p.state?.subs) {
    const others = Object.entries(p.state.subs).filter(([who]) => who !== pid).flatMap(([, ids]) => ids);
    const mine = p.state.subs[pid] || [];
    fields.nominations = fields.nominations.filter((n) => !others.includes(n.id) || mine.includes(n.id));
  }
  for (const n of fields.nominations) if (isSecretNomination(p, n.id)) n.by = null;
}

export function publicProcess(p, pid, doc) {
  if (!p) return null;
  const st = p.status === "running" ? p.stages[p.current] : null;
  const out = {
    id: p.id,
    preset: p.preset,
    name: p.name,
    rules: p.rules,
    status: p.status,
    started_by: p.started_by,
    attendees: p.attendees,
    min_people: minPeopleOf(p),
    can_join: canJoin(p),
    stages: p.stages,
    current: p.current,
    candidates: st?.type === "nominate" && st.anonymous ? [] : p.candidates,
    history: p.history,
    result: p.result,
    you: { taking_part: !!pid && p.attendees.includes(pid), vetoed: !!pid && p.vetoers.includes(pid) },
    step: null,
  };
  if (p.status === "lobby") {
    out.step = { type: "lobby", waiting_for: "begin_guided_pick" };
    if (p.stages[0]?.type === "nominate") {
      const subs = p.state?.subs || {}, done = p.state?.done || [];
      Object.assign(out.step, {
        per_person: p.stages[0].per_person,
        done,
        counts: Object.fromEntries(Object.entries(subs).map(([k, v]) => [k, v.length])),
        yours: subs[pid] || [],
      });
    }
    return out;
  }
  if (!st || !p.state) return out;
  const s = p.state;
  switch (st.type) {
    case "nominate":
      out.step = {
        type: "nominate",
        done: s.done,
        counts: Object.fromEntries(Object.entries(s.subs).map(([k, v]) => [k, v.length])),
        yours: s.subs[pid] || [],
        waiting_on: p.attendees.filter((x) => !s.done.includes(x)),
      };
      break;
    case "swipe": {
      const progress = {};
      for (const a of p.attendees) {
        const need = swipeTargets(doc, p, st, a);
        progress[a] = { swiped: need.filter((id) => id in (s.swipes[a] || {})).length, total: need.length };
      }
      out.step = {
        type: "swipe",
        progress,
        yours: s.swipes[pid] || {},
        to_swipe: pid ? swipeTargets(doc, p, st, pid) : [],
        waiting_on: p.attendees.filter((a) => progress[a].swiped < progress[a].total),
      };
      break;
    }
    case "eliminate": {
      const turnPid = s.order[s.turn % s.order.length];
      out.step = {
        type: "eliminate",
        order: s.order,
        turn: turnPid,
        round: Math.floor(s.turn / s.order.length) + 1,
        cuts: s.cuts.map((c) => (st.anonymous ? { nomination_id: c.nomination_id } : c)),
        waiting_on: [turnPid],
      };
      break;
    }
    case "veto":
      out.step = {
        type: "veto",
        submitted: Object.keys(s.slips),
        yours: pid && pid in s.slips ? { nomination_id: s.slips[pid] } : null,
        waiting_on: p.attendees.filter((a) => !(a in s.slips)),
      };
      break;
    case "vote":
      out.step = s.runoff
        ? {
            type: "runoff",
            label: s.runoff.label,
            tied: s.runoff.tied,
            voters: s.runoff.voters.length,
            you_vote: !!pid && s.runoff.voters.includes(pid),
            yours: s.runoff.ballots[pid] ?? null,
            submitted: Object.keys(s.runoff.ballots).length,
            waiting_on_count: s.runoff.voters.filter((v) => !(v in s.runoff.ballots)).length,
          }
        : {
            // Counts only: listing who may vote would reveal who used a veto.
            type: "vote",
            points: st.points,
            voters: s.eligible.length,
            you_vote: !!pid && s.eligible.includes(pid),
            submitted: Object.keys(s.ballots).length,
            yours: s.ballots[pid] || null,
            waiting_on_count: s.eligible.filter((a) => !(a in s.ballots)).length,
          };
      break;
  }
  return out;
}

// ---------- seeded randomness (stable per process, so retries and tests agree) ----------

function rng(seed) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

function shuffle(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function draw(p, pool, salt) {
  const sorted = [...pool].sort();
  return sorted[Math.floor(rng(`${p.seed}:${salt}`)() * sorted.length)];
}
