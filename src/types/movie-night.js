// Movie night document type.
// Fields, named edits (operations), a movie lookup (TMDB), and enrichment that fills in
// poster / trailer / overview after a movie is nominated. Agents and the web UI use the same ops.

import { DATE_SCHEMA, UserError, timeout, weekdayOf } from "../util.js";
import { searchMovies, movieDetails } from "../providers/tmdb.js";
import {
  PRESETS, STAGE_SCHEMA, startProcess, endProcess, advanceProcess, addAttendee, beginProcess, checkNominateQuota, recordNominations,
  finishNominating, recordSwipes, recordCut, recordVeto, recordBallot, recordRunoff, redactNominations, publicProcess, ordinal,
} from "../process.js";

const MOVIE_REF = {
  anyOf: [
    {
      type: "object",
      required: ["tmdb_id"],
      properties: { tmdb_id: { type: "integer" } },
    },
    {
      type: "object",
      required: ["title"],
      properties: { title: { type: "string", minLength: 1, maxLength: 200 }, year: { type: "integer" } },
    },
  ],
};

export const movieNight = {
  type: "movie-night",
  label: "Movie night",
  description:
    "Plan a movie night together: pick a date everyone can make, nominate movies (posters, trailers and descriptions are pulled in automatically), vote, and lock in the pick.",

  initialFields() {
    return { seq: 0, date_options: [], nominations: [], decision: null, notes: [], process: null };
  },

  providers: {
    movies: {
      description:
        "Search movies by title (TMDB). Returns candidates with tmdb_id, title, year, a short overview and a poster thumbnail. Use the tmdb_id with the `nominate` operation. Add a year to the query results by passing options.year when the person gave one.",
      search: (query, env, options = {}) => searchMovies(query, env, { year: options.year }),
    },
  },

  operations: {
    add_date_options: {
      description: "Add candidate dates for the movie night.",
      params: {
        type: "object",
        required: ["dates"],
        properties: { dates: { type: "array", minItems: 1, maxItems: 14, items: DATE_SCHEMA } },
      },
      apply(doc, { dates }) {
        const f = doc.fields;
        const added = [];
        for (const date of dates) {
          if (!f.date_options.some((d) => d.date === date)) {
            f.date_options.push({ date, available: [] });
            added.push(date);
          }
        }
        sortDates(f);
        return { summary: added.length ? `added date options ${added.map(pretty).join(", ")}` : "date options already present" };
      },
    },

    remove_date_option: {
      description: "Remove a candidate date.",
      params: { type: "object", required: ["date"], properties: { date: DATE_SCHEMA } },
      apply(doc, { date }) {
        const f = doc.fields;
        const before = f.date_options.length;
        f.date_options = f.date_options.filter((d) => d.date !== date);
        if (f.date_options.length === before) throw new UserError(`${date} is not a date option.`);
        if (f.decision?.date === date) f.decision.date = null;
        return { summary: `removed date option ${pretty(date)}` };
      },
    },

    set_availability: {
      description:
        "Record which dates the acting person can make. Dates that aren't options yet are added. With replace=true (default) the person is marked unavailable on every date not listed — use that when they state their availability. Use replace=false to add dates to what they already said (\"I can also do Friday\"). Use unavailable_dates for \"I can't do Thursday anymore\".",
      params: {
        type: "object",
        properties: {
          available_dates: { type: "array", maxItems: 14, items: DATE_SCHEMA },
          unavailable_dates: { type: "array", maxItems: 14, items: DATE_SCHEMA },
          replace: { type: "boolean" },
        },
      },
      apply(doc, params, ctx) {
        const f = doc.fields;
        const pid = requireActor(ctx);
        const available = params.available_dates || [];
        const unavailable = params.unavailable_dates || [];
        const replace = params.replace ?? (available.length > 0 && unavailable.length === 0);
        if (!available.length && !unavailable.length) throw new UserError("Give available_dates and/or unavailable_dates.");
        for (const date of available) {
          if (!f.date_options.some((d) => d.date === date)) f.date_options.push({ date, available: [] });
        }
        for (const opt of f.date_options) {
          const has = opt.available.includes(pid);
          const shouldHave = available.includes(opt.date) || (!replace && has && !unavailable.includes(opt.date));
          if (shouldHave && !has) opt.available.push(pid);
          if (!shouldHave && has) opt.available = opt.available.filter((p) => p !== pid);
        }
        sortDates(f);
        doc.participants[pid].responded_dates = true;
        const parts = [];
        if (available.length) parts.push(`can do ${available.map(pretty).join(" or ")}`);
        if (unavailable.length) parts.push(`can't do ${unavailable.map(pretty).join(" or ")}`);
        return { summary: parts.join("; ") };
      },
    },

    nominate: {
      description:
        "Nominate movies. Prefer {tmdb_id} from a `movies` search; {title, year} also works and is resolved to the best match. Poster, trailer, runtime and description are filled in automatically. Nominating counts as the nominator's vote. Already-nominated movies are skipped.",
      params: {
        type: "object",
        required: ["movies"],
        properties: { movies: { type: "array", minItems: 1, maxItems: 10, items: MOVIE_REF } },
      },
      async prepare(params, ctx) {
        const resolved = [];
        const missing = [];
        for (const ref of params.movies) {
          if (ref.tmdb_id) {
            // Best-effort title so the activity feed says "Heat", not "TMDB #949". Cached; never blocks long.
            const d = await Promise.race([movieDetails(ref.tmdb_id, ctx.env).catch(() => null), timeout(600, null)]);
            resolved.push({ tmdb_id: ref.tmdb_id, title: d?.title ?? null, year: d?.year ?? null });
            continue;
          }
          const results = await searchMovies(ref.title, ctx.env, { year: ref.year, limit: 3 });
          const pick = results[0];
          if (!pick) missing.push(ref.year ? `${ref.title} (${ref.year})` : ref.title);
          else resolved.push({ tmdb_id: pick.id, title: pick.title, year: pick.year });
        }
        if (missing.length) {
          throw new UserError(`Couldn't find: ${missing.join(", ")}. Search with the \`movies\` provider and nominate by tmdb_id.`);
        }
        return { movies: resolved };
      },
      apply(doc, { movies }, ctx) {
        const f = doc.fields;
        const pid = requireActor(ctx);
        // During a guided pick's suggest step, this is how people turn in their suggestions.
        const forProcess = checkNominateQuota(doc, pid, movies.length);
        const secret = forProcess && f.process.stages[f.process.current].anonymous;
        const added = [];
        const skipped = [];
        const enrich = [];
        const ids = [];
        for (const m of movies) {
          const existing = f.nominations.find((n) => n.tmdb_id === m.tmdb_id);
          if (existing) {
            skipped.push(existing.movie.title || `#${m.tmdb_id}`);
            ids.push(existing.id);
            continue;
          }
          const id = `n${++f.seq}`;
          ids.push(id);
          f.nominations.push({
            id,
            tmdb_id: m.tmdb_id,
            by: pid,
            votes: forProcess ? [] : [pid], // a movie in a guided pick's pot isn't a vote
            added_at: ctx.now,
            status: "loading",
            movie: { title: m.title, year: m.year },
          });
          added.push(m.title ? `${m.title}${m.year ? ` (${m.year})` : ""}` : `TMDB #${m.tmdb_id}`);
          enrich.push({ kind: "movie_details", nomination_id: id, tmdb_id: m.tmdb_id });
        }
        let summary = added.length ? `nominated ${added.join(", ")}` : "nothing new to nominate";
        if (skipped.length) summary += ` (already nominated: ${skipped.join(", ")})`;
        if (forProcess) {
          recordNominations(doc, pid, ids, ctx.now);
          if (secret) summary = movies.length === 1 ? "turned in a suggestion" : `turned in ${movies.length} suggestions`;
        }
        return { summary, enrich };
      },
    },

    withdraw_nomination: {
      description: "Remove a nomination by its id (e.g. \"n3\").",
      params: { type: "object", required: ["nomination_id"], properties: { nomination_id: { type: "string" } } },
      apply(doc, { nomination_id }) {
        const f = doc.fields;
        const n = findNomination(f, nomination_id);
        const p = f.process;
        if (p?.status === "running" && (p.candidates.includes(nomination_id) || Object.values(p.state?.subs || {}).flat().includes(nomination_id))) {
          throw new UserError("That movie is part of the guided pick that's running. End the guided pick first (end_guided_pick) to remove it.");
        }
        f.nominations = f.nominations.filter((x) => x !== n);
        if (f.decision?.nomination_id === nomination_id) f.decision.nomination_id = null;
        return { summary: `withdrew ${n.movie.title || nomination_id}` };
      },
    },

    vote: {
      description:
        "Vote for nominations (approval voting: one vote per movie per person). replace=true clears the person's other votes first — use it when they give their full list of picks.",
      params: {
        type: "object",
        required: ["nomination_ids"],
        properties: {
          nomination_ids: { type: "array", minItems: 1, maxItems: 20, items: { type: "string" } },
          replace: { type: "boolean" },
        },
      },
      apply(doc, { nomination_ids, replace = false }, ctx) {
        const f = doc.fields;
        const pid = requireActor(ctx);
        const targets = nomination_ids.map((id) => findNomination(f, id));
        if (replace) for (const n of f.nominations) n.votes = n.votes.filter((p) => p !== pid);
        for (const n of targets) if (!n.votes.includes(pid)) n.votes.push(pid);
        doc.participants[pid].responded_votes = true;
        return { summary: `voted for ${targets.map((n) => n.movie.title || n.id).join(", ")}` };
      },
    },

    unvote: {
      description: "Remove the acting person's vote from nominations.",
      params: {
        type: "object",
        required: ["nomination_ids"],
        properties: { nomination_ids: { type: "array", minItems: 1, items: { type: "string" } } },
      },
      apply(doc, { nomination_ids }, ctx) {
        const f = doc.fields;
        const pid = requireActor(ctx);
        const targets = nomination_ids.map((id) => findNomination(f, id));
        for (const n of targets) n.votes = n.votes.filter((p) => p !== pid);
        return { summary: `removed vote from ${targets.map((n) => n.movie.title || n.id).join(", ")}` };
      },
    },

    decide: {
      description:
        "Lock in the final date and/or movie. Only do this when the person explicitly asks to decide. Pass clear=true to undo the decision.",
      params: {
        type: "object",
        properties: { date: DATE_SCHEMA, nomination_id: { type: "string" }, clear: { type: "boolean" } },
      },
      apply(doc, { date, nomination_id, clear }, ctx) {
        const f = doc.fields;
        if (nomination_id && (f.process?.status === "running" || f.process?.status === "lobby")) {
          throw new UserError("A guided pick is choosing the movie. Let it finish, or end it (end_guided_pick) to pick by hand.");
        }
        if (clear) {
          f.decision = null;
          return { summary: "cleared the decision" };
        }
        if (!date && !nomination_id) throw new UserError("Give a date and/or nomination_id.");
        if (date && !f.date_options.some((d) => d.date === date)) throw new UserError(`${date} is not a date option.`);
        const n = nomination_id ? findNomination(f, nomination_id) : null;
        f.decision = {
          date: date ?? f.decision?.date ?? null,
          nomination_id: n ? n.id : f.decision?.nomination_id ?? null,
          by: ctx.actor?.pid ?? null,
        };
        const parts = [];
        if (date) parts.push(pretty(date));
        if (n) parts.push(n.movie.title || n.id);
        return { summary: `decided: ${parts.join(", ")}` };
      },
    },

    add_note: {
      description: "Add a short note (snacks, whose place, start time…).",
      params: { type: "object", required: ["text"], properties: { text: { type: "string", minLength: 1, maxLength: 1000 } } },
      apply(doc, { text }, ctx) {
        const f = doc.fields;
        f.notes.push({ id: `note${++f.seq}`, by: ctx.actor?.pid ?? null, text, at: ctx.now });
        return { summary: `added a note` };
      },
    },

    start_guided_pick: {
      description:
        "Start a guided process for choosing the movie. Only when the person asks for one. Use a preset — " +
        Object.entries(PRESETS).map(([k, v]) => `"${k}" (${v.name}: ${v.blurb})`).join("; ") +
        " — or build a custom process from `stages`, in order. Stage types: nominate {per_person, anonymous, include_existing}, swipe {skip_own}, eliminate {order}, veto {allow_abstain, vetoers_lose_vote}, vote {points e.g. [3,2,1], eligible: everyone|non_vetoers, tiebreakers: most_second_choice|vetoers_runoff|non_supporters_runoff|random}, pick {method: random|most_votes}. If a process can end with more than one movie, a random draw settles it. Put the person's own wording of the rules in `rules`, including norms the board can't enforce (like 'no discussion'). Optional `attendees` (names) limits who takes part; default is everyone on the board. While it runs, people act with nominate (during a suggest step), finish_nominating, swipe, eliminate, veto, rank_vote and runoff_vote; get_document shows the current step and whose turn it is.",
      params: {
        type: "object",
        properties: {
          preset: { type: "string", enum: Object.keys(PRESETS) },
          name: { type: "string", maxLength: 60 },
          rules: { type: "string", maxLength: 2000 },
          stages: { type: "array", minItems: 1, maxItems: 8, items: STAGE_SCHEMA },
          attendees: { type: "array", maxItems: 30, items: { type: "string" } },
          lobby: { type: "boolean", description: "Open a lobby first: people who join the board become players until someone calls begin_guided_pick (and, if the first step is suggesting, until that step ends). Use it for parties where friends join from a shared link." },
          min_people: { type: "integer", description: "Fewest people needed before it can begin (Swipe match: 2)." },
        },
      },
      apply(doc, params, ctx) {
        return startProcess(doc, params, ctx);
      },
    },

    begin_guided_pick: {
      description: "Close the lobby and begin the guided pick with everyone who has joined. Only when the person says everyone's here.",
      params: { type: "object", properties: {} },
      apply(doc, _params, ctx) {
        return beginProcess(doc, ctx);
      },
    },

    end_guided_pick: {
      description: "End the guided pick (or close it once it's finished). The board goes back to normal; a movie it already picked stays picked.",
      params: { type: "object", properties: {} },
      apply(doc) {
        return endProcess(doc);
      },
    },

    advance_guided_pick: {
      description:
        "Move the guided pick past people who haven't acted yet (missing swipes count as no, missing slips as blank, missing ballots are skipped; in a cut step it skips the current turn). Only when the person asks.",
      params: { type: "object", properties: {} },
      apply(doc, _params, ctx) {
        return advanceProcess(doc, ctx.now);
      },
    },

    finish_nominating: {
      description: "During a guided pick's suggest step: the acting person is done suggesting (they can stop short of the limit).",
      params: { type: "object", properties: {} },
      apply(doc, _params, ctx) {
        return finishNominating(doc, requireActor(ctx), ctx.now);
      },
    },

    swipe: {
      description: "During a swipe step: swipe on movies for the acting person. like=true is a right swipe (yes), false is left (no). Send several at once.",
      params: {
        type: "object",
        required: ["swipes"],
        properties: {
          swipes: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: { type: "object", required: ["nomination_id", "like"], properties: { nomination_id: { type: "string" }, like: { type: "boolean" } } },
          },
        },
      },
      apply(doc, { swipes }, ctx) {
        return recordSwipes(doc, requireActor(ctx), swipes, ctx.now);
      },
    },

    eliminate: {
      description: "During a cut step, on the acting person's turn: cut the movie they least want to watch.",
      params: { type: "object", required: ["nomination_id"], properties: { nomination_id: { type: "string" } } },
      apply(doc, { nomination_id }, ctx) {
        return recordCut(doc, requireActor(ctx), nomination_id, ctx.now);
      },
    },

    veto: {
      description: "During a veto step: turn in the acting person's secret slip. Give nomination_id to veto that movie, or abstain=true for a blank slip.",
      params: { type: "object", properties: { nomination_id: { type: "string" }, abstain: { type: "boolean" } } },
      apply(doc, { nomination_id, abstain }, ctx) {
        if (!nomination_id && !abstain) throw new UserError("Give nomination_id to veto a movie, or abstain=true for a blank slip.");
        return recordVeto(doc, requireActor(ctx), abstain ? null : nomination_id, ctx.now);
      },
    },

    rank_vote: {
      description: "During a vote step: the acting person's secret ballot, best first (ranking[0] is 1st choice). Rank as many as the step has point values.",
      params: {
        type: "object",
        required: ["ranking"],
        properties: { ranking: { type: "array", minItems: 1, maxItems: 5, items: { type: "string" } } },
      },
      apply(doc, { ranking }, ctx) {
        return recordBallot(doc, requireActor(ctx), ranking, ctx.now);
      },
    },

    runoff_vote: {
      description: "During a tie-breaking vote: the acting person picks one of the tied movies (only if they're one of the tie-breaking voters).",
      params: { type: "object", required: ["nomination_id"], properties: { nomination_id: { type: "string" } } },
      apply(doc, { nomination_id }, ctx) {
        return recordRunoff(doc, requireActor(ctx), nomination_id, ctx.now);
      },
    },

    rename: {
      description: "Rename the document.",
      params: { type: "object", required: ["title"], properties: { title: { type: "string", minLength: 1, maxLength: 120 } } },
      apply(doc, { title }) {
        doc.title = title;
        return { summary: `renamed to “${title}”` };
      },
    },
  },

  // Runs after an edit is saved. Returns a function that applies the result to the doc.
  async enrich(task, env) {
    if (task.kind !== "movie_details") return null;
    try {
      const details = await movieDetails(task.tmdb_id, env);
      return (doc) => {
        const n = doc.fields.nominations.find((x) => x.id === task.nomination_id);
        if (!n) return null;
        n.movie = details;
        n.status = "ready";
        return null; // details just appear; no activity line (it would also leak secret suggestions)
      };
    } catch (err) {
      return (doc) => {
        const n = doc.fields.nominations.find((x) => x.id === task.nomination_id);
        if (!n) return null;
        n.status = "error";
        n.error = String(err.message || err);
        return null;
      };
    }
  },

  // Computed facts for people and agents: leaderboard, best dates, who hasn't weighed in.
  onJoin(doc, pid) {
    addAttendee(doc, pid);
  },

  // What one viewer may see (secret suggestions, slips, ballots and swipes are stripped).
  redact(doc, pid) {
    if (!doc.fields.process) return doc;
    const fields = structuredClone(doc.fields);
    redactNominations(fields, pid);
    fields.process = publicProcess(doc.fields.process, pid, doc);
    return { ...doc, fields };
  },

  view(doc) {
    const f = doc.fields;
    const pids = Object.keys(doc.participants);
    const names = (list) => list.map((p) => doc.participants[p]?.name || "someone");
    const leaderboard = [...f.nominations]
      .sort((a, b) => b.votes.length - a.votes.length || a.added_at.localeCompare(b.added_at))
      .map((n) => ({ id: n.id, title: n.movie.title, year: n.movie.year, votes: n.votes.length, voters: names(n.votes) }));
    const best_dates = [...f.date_options]
      .sort((a, b) => b.available.length - a.available.length || a.date.localeCompare(b.date))
      .map((d) => ({
        date: d.date,
        weekday: weekdayOf(d.date),
        available: d.available.length,
        everyone: pids.length > 0 && d.available.length === pids.length,
        who: names(d.available),
      }));
    const waiting_on = {
      dates: names(pids.filter((p) => !doc.participants[p].responded_dates)),
      votes: names(
        pids.filter((p) => !doc.participants[p].responded_votes && !f.nominations.some((n) => n.votes.includes(p))),
      ),
    };
    return { leaderboard, best_dates, waiting_on };
  },

  markdown(doc, view) {
    const f = doc.fields;
    const name = (pid) => doc.participants[pid]?.name || "someone";
    const lines = guidedMarkdown(doc);
    if (doc.party && f.decision?.nomination_id) {
      const n = f.nominations.find((x) => x.id === f.decision.nomination_id);
      if (n) lines.push(`**Picked:** ${n.movie.title}${n.movie.year ? ` (${n.movie.year})` : ""}`, "");
    } else if (f.decision && (f.decision.date || f.decision.nomination_id)) {
      const n = f.nominations.find((x) => x.id === f.decision.nomination_id);
      lines.push(
        `**Decided:** ${f.decision.date ? pretty(f.decision.date) : "date TBD"} — ${n ? `${n.movie.title}${n.movie.year ? ` (${n.movie.year})` : ""}` : "movie TBD"}`,
        "",
      );
    }
    if (!doc.party) lines.push("## Dates");
    if (!doc.party && !view.best_dates.length) lines.push("_No dates yet._");
    for (const d of doc.party ? [] : view.best_dates) {
      lines.push(`- ${pretty(d.date)} — ${d.available} available${d.everyone ? " (everyone!)" : ""}${d.who.length ? `: ${d.who.join(", ")}` : ""}`);
    }
    lines.push("", doc.party ? "## The pot" : "## Nominations (most votes first)");
    if (!f.nominations.length) lines.push("_No movies nominated yet._");
    for (const row of view.leaderboard) {
      const n = f.nominations.find((x) => x.id === row.id);
      const m = n.movie;
      const meta = [m.year, m.runtime ? `${m.runtime} min` : null, ...(m.genres || [])].filter(Boolean).join(" · ");
      lines.push(`- **[${n.id}] ${m.title || `TMDB #${n.tmdb_id}`}**${meta ? ` — ${meta}` : ""}`);
      lines.push(doc.party ? `  - added by ${n.by ? name(n.by) : "someone"}` : `  - ${row.votes} vote(s): ${row.voters.join(", ")} · nominated by ${name(n.by)}`);
      if (m.overview) lines.push(`  - ${m.overview}`);
      if (m.trailer_url) lines.push(`  - Trailer: ${m.trailer_url}`);
      if (n.status === "loading") lines.push("  - _details loading…_");
    }
    if (f.notes.length && !doc.party) {
      lines.push("", "## Notes");
      for (const note of f.notes) lines.push(`- ${name(note.by)}: ${note.text}`);
    }
    const w = view.waiting_on;
    if (!doc.party && (w.dates.length || w.votes.length)) {
      lines.push("", "## Waiting on");
      if (w.dates.length) lines.push(`- Availability: ${w.dates.join(", ")}`);
      if (w.votes.length) lines.push(`- Votes: ${w.votes.join(", ")}`);
    }
    return lines.join("\n");
  },
};

function requireActor(ctx) {
  const pid = ctx.actor?.pid;
  if (!pid) {
    throw new UserError(
      "This edit needs to know who is making it. Use the person's personal link (it has ?p=…), or call the `join` operation with their name first.",
      403,
    );
  }
  return pid;
}

function findNomination(f, id) {
  const n = f.nominations.find((x) => x.id === id);
  if (!n) throw new UserError(`No nomination with id ${id}. Current ids: ${f.nominations.map((x) => x.id).join(", ") || "none"}.`);
  return n;
}

function sortDates(f) {
  f.date_options.sort((a, b) => a.date.localeCompare(b.date));
}

// "Wed Dec 2": what people say, and what agents echo back.
function pretty(date) {
  const d = new Date(`${date}T12:00:00Z`);
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).replace(",", "");
}

// The guided pick, for agents reading the board as text. Uses the already-redacted public process.
export function historyText(entry, titleOf) {
  return entry.text
    .replace("{movies}", (entry.ids || []).map(titleOf).join(", "))
    .replace("{scores}", (entry.scores || []).map((r) => `${titleOf(r.id)} ${r.n} ${r.unit}${r.n === 1 ? "" : "s"}`).join(", "));
}

function guidedMarkdown(doc) {
  const p = doc.fields.process;
  if (!p) return [];
  const name = (pid) => doc.participants[pid]?.name || "someone";
  const titleOf = (id) => {
    const n = doc.fields.nominations.find((x) => x.id === id);
    return n ? `${n.movie.title || `TMDB #${n.tmdb_id}`} [${id}]` : id;
  };
  const steps = p.stages.map((s, i) => `${i + 1}. ${s.label}${p.status === "running" && i === p.current ? " (now)" : ""}`).join("  ");
  const lines = [`## Guided pick: ${p.name} (${p.status === "running" ? `step ${p.current + 1} of ${p.stages.length}` : p.status === "lobby" ? "waiting for people to join" : "finished"})`, "", steps, ""];
  for (const r of p.rules.split("\n")) lines.push(`> ${r}`);
  lines.push("");
  const st = p.step;
  if (p.status === "lobby") {
    lines.push(`Now: the lobby is open. Players so far: ${p.attendees.map(name).join(", ")}. Anyone who joins the board now is in. \`begin_guided_pick\` starts it when everyone's here.`);
  }
  if (p.status === "running" && st) {
    const stage = p.stages[p.current];
    if (st.type === "nominate") {
      lines.push(`Now: each person suggests ${stage.per_person === 1 ? "one movie" : `up to ${stage.per_person} movies`}${stage.anonymous ? " (secret until everyone is done)" : ""} with \`nominate\`; \`finish_nominating\` to stop early.`);
      lines.push(`Waiting on: ${st.waiting_on.map(name).join(", ") || "no one"}.`);
      if (st.yours.length) lines.push(`Your suggestions: ${st.yours.map(titleOf).join(", ")}.`);
    } else if (st.type === "swipe") {
      lines.push("Now: everyone swipes right (like=true) or left on each movie with `swipe`.");
      lines.push(`Waiting on: ${st.waiting_on.map((a) => `${name(a)} (${st.progress[a].swiped}/${st.progress[a].total})`).join(", ") || "no one"}.`);
      const left = st.to_swipe.filter((id) => !(id in st.yours));
      if (doc.fields.process.you.taking_part) lines.push(left.length ? `For you to swipe: ${left.map(titleOf).join(", ")}.` : "You've swiped on everything.");
    } else if (st.type === "eliminate") {
      lines.push(`Now: round ${st.round}. ${name(st.turn)} cuts one movie with \`eliminate\`. Turn order: ${st.order.map(name).join(", ")}.`);
      for (const c of st.cuts) lines.push(`- Cut: ${titleOf(c.nomination_id)}${c.pid ? ` (by ${name(c.pid)})` : ""}`);
    } else if (st.type === "veto") {
      lines.push(`Now: everyone turns in one secret veto slip with \`veto\` (a movie, or abstain=true${stage.allow_abstain ? "" : " is not allowed here"}). ${st.submitted.length} of ${p.attendees.length} slips are in.`);
      lines.push(`Waiting on: ${st.waiting_on.map(name).join(", ") || "no one"}.`);
    } else if (st.type === "vote") {
      lines.push(`Now: secret ranked vote with \`rank_vote\`: ${st.points.map((pt, i) => `${ordinal(i + 1)} choice ${pt} pt${pt === 1 ? "" : "s"}`).join(", ")}. ${st.submitted} of ${st.voters} ballots are in.`);
      if (p.you.taking_part) lines.push(st.you_vote ? (st.yours ? "Your ballot is in." : "You haven't voted yet.") : "You sit out this vote (you used a veto).");
    } else if (st.type === "runoff") {
      lines.push(`Now: ${st.label} between ${st.tied.map(titleOf).join(" and ")} with \`runoff_vote\`. ${st.submitted} of ${st.voters} in.`);
      if (p.you.taking_part) lines.push(st.you_vote ? (st.yours ? "Your tie-breaking vote is in." : "You're one of the tie-breaking voters.") : "You're not voting in this tiebreak.");
    }
    if (p.candidates.length) lines.push(`Still in: ${p.candidates.map(titleOf).join(", ")}.`);
  }
  if (p.result) lines.push(`**Picked: ${titleOf(p.result.nomination_id)}** (${p.result.how}).`);
  if (p.history.length) {
    lines.push("", "What happened:");
    for (const h of p.history) lines.push(`- ${historyText(h, titleOf)}`);
  }
  lines.push("");
  return lines;
}
