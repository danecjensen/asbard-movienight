// Movie night document type.
// Fields, named edits (operations), a movie lookup (TMDB), and enrichment that fills in
// poster / trailer / overview after a movie is nominated. Agents and the web UI use the same ops.

import { DATE_SCHEMA, UserError, timeout, weekdayOf } from "../util.js";
import { searchMovies, movieDetails } from "../providers/tmdb.js";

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
    return { seq: 0, date_options: [], nominations: [], decision: null, notes: [] };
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
        const added = [];
        const skipped = [];
        const enrich = [];
        for (const m of movies) {
          const existing = f.nominations.find((n) => n.tmdb_id === m.tmdb_id);
          if (existing) {
            skipped.push(existing.movie.title || `#${m.tmdb_id}`);
            continue;
          }
          const id = `n${++f.seq}`;
          f.nominations.push({
            id,
            tmdb_id: m.tmdb_id,
            by: pid,
            votes: [pid],
            added_at: ctx.now,
            status: "loading",
            movie: { title: m.title, year: m.year },
          });
          added.push(m.title ? `${m.title}${m.year ? ` (${m.year})` : ""}` : `TMDB #${m.tmdb_id}`);
          enrich.push({ kind: "movie_details", nomination_id: id, tmdb_id: m.tmdb_id });
        }
        let summary = added.length ? `nominated ${added.join(", ")}` : "nothing new to nominate";
        if (skipped.length) summary += ` (already nominated: ${skipped.join(", ")})`;
        return { summary, enrich };
      },
    },

    withdraw_nomination: {
      description: "Remove a nomination by its id (e.g. \"n3\").",
      params: { type: "object", required: ["nomination_id"], properties: { nomination_id: { type: "string" } } },
      apply(doc, { nomination_id }) {
        const f = doc.fields;
        const n = findNomination(f, nomination_id);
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
        return `filled in details for ${details.title}`;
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
    const lines = [];
    if (f.decision && (f.decision.date || f.decision.nomination_id)) {
      const n = f.nominations.find((x) => x.id === f.decision.nomination_id);
      lines.push(
        `**Decided:** ${f.decision.date ? pretty(f.decision.date) : "date TBD"} — ${n ? `${n.movie.title}${n.movie.year ? ` (${n.movie.year})` : ""}` : "movie TBD"}`,
        "",
      );
    }
    lines.push("## Dates");
    if (!view.best_dates.length) lines.push("_No dates yet._");
    for (const d of view.best_dates) {
      lines.push(`- ${pretty(d.date)} — ${d.available} available${d.everyone ? " (everyone!)" : ""}${d.who.length ? `: ${d.who.join(", ")}` : ""}`);
    }
    lines.push("", "## Nominations (most votes first)");
    if (!f.nominations.length) lines.push("_No movies nominated yet._");
    for (const row of view.leaderboard) {
      const n = f.nominations.find((x) => x.id === row.id);
      const m = n.movie;
      const meta = [m.year, m.runtime ? `${m.runtime} min` : null, ...(m.genres || [])].filter(Boolean).join(" · ");
      lines.push(`- **[${n.id}] ${m.title || `TMDB #${n.tmdb_id}`}**${meta ? ` — ${meta}` : ""}`);
      lines.push(`  - ${row.votes} vote(s): ${row.voters.join(", ")} · nominated by ${name(n.by)}`);
      if (m.overview) lines.push(`  - ${m.overview}`);
      if (m.trailer_url) lines.push(`  - Trailer: ${m.trailer_url}`);
      if (n.status === "loading") lines.push("  - _details loading…_");
    }
    if (f.notes.length) {
      lines.push("", "## Notes");
      for (const note of f.notes) lines.push(`- ${name(note.by)}: ${note.text}`);
    }
    const w = view.waiting_on;
    if (w.dates.length || w.votes.length) {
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
