import { DurableObject } from "cloudflare:workers";
const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function randomId(length = 10) {
const bytes = new Uint8Array(length);
crypto.getRandomValues(bytes);
let out = "";
for (const b of bytes)
out += ALPHABET[b % ALPHABET.length];
return out;
}
function json(data, status = 200, headers = {}) {
return new Response(JSON.stringify(data), {
status,
headers: { "content-type": "application/json; charset=utf-8", ...headers },
});
}
class UserError extends Error {
constructor(message, status = 400) {
super(message);
this.status = status;
}
}
function validate(schema, value, path = "params") {
const errors = [];
check(schema, value, path, errors);
return errors;
}
function typeOf(v) {
if (v === null)
return "null";
if (Array.isArray(v))
return "array";
if (Number.isInteger(v))
return "integer";
return typeof v;
}
function check(schema, value, path, errors) {
if (!schema)
return;
if (schema.anyOf) {
const ok = schema.anyOf.some((s) => validate(s, value, path).length === 0);
if (!ok)
errors.push(`${path} does not match any allowed shape`);
return;
}
if (schema.type) {
const t = typeOf(value);
const types = Array.isArray(schema.type) ? schema.type : [schema.type];
const matches = types.some((want) => want === t || (want === "number" && t === "integer"));
if (!matches) {
errors.push(`${path} should be ${types.join(" or ")}, got ${t}`);
return;
}
}
if (schema.enum && !schema.enum.includes(value)) {
errors.push(`${path} must be one of: ${schema.enum.join(", ")}`);
}
if (typeof value === "string") {
if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
errors.push(`${path} has the wrong format (${schema.description || schema.pattern})`);
}
if (schema.minLength != null && value.length < schema.minLength)
errors.push(`${path} is too short`);
if (schema.maxLength != null && value.length > schema.maxLength)
errors.push(`${path} is too long (max ${schema.maxLength})`);
}
if (Array.isArray(value)) {
if (schema.minItems != null && value.length < schema.minItems)
errors.push(`${path} needs at least ${schema.minItems} item(s)`);
if (schema.maxItems != null && value.length > schema.maxItems)
errors.push(`${path} allows at most ${schema.maxItems} items`);
if (schema.items)
value.forEach((v, i) => check(schema.items, v, `${path}[${i}]`, errors));
}
if (value && typeof value === "object" && !Array.isArray(value)) {
for (const key of schema.required || []) {
if (value[key] === undefined)
errors.push(`${path}.${key} is required`);
}
if (schema.properties) {
for (const [key, sub] of Object.entries(schema.properties)) {
if (value[key] !== undefined)
check(sub, value[key], `${path}.${key}`, errors);
}
if (schema.additionalProperties === false) {
for (const key of Object.keys(value)) {
if (!(key in schema.properties))
errors.push(`${path}.${key} is not allowed`);
}
}
}
}
}
const DATE_SCHEMA = {
type: "string",
pattern: "^\\d{4}-\\d{2}-\\d{2}$",
description: "YYYY-MM-DD",
};
function timeout(ms, fallback) {
return new Promise((resolve) => setTimeout(() => resolve(fallback), ms));
}
function escapeHtml(s) {
return String(s ?? "")
.replace(/&/g, "&amp;")
.replace(/</g, "&lt;")
.replace(/>/g, "&gt;")
.replace(/"/g, "&quot;")
.replace(/'/g, "&#39;");
}
function todayIn(timezone) {
const now = new Date();
const fmt = new Intl.DateTimeFormat("en-CA", {
timeZone: timezone,
year: "numeric",
month: "2-digit",
day: "2-digit",
weekday: "long",
});
const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday };
}
function weekdayOf(dateStr) {
const d = new Date(`${dateStr}T12:00:00Z`);
return d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
}
const API = "https://api.themoviedb.org/3";
const IMG = "https://image.tmdb.org/t/p";
const SEARCH_TTL = 60 * 60 * 6;
const DETAILS_TTL = 60 * 60 * 24 * 7;
class ProviderError extends Error {
name = "ProviderError";
}
function authFor(token) {
if (!token)
throw new ProviderError("Movie search isn't configured yet (TMDB_TOKEN secret is missing).");
if (/^[a-f0-9]{32}$/i.test(token))
return { query: `api_key=${token}`, headers: {} };
return { query: "", headers: { Authorization: `Bearer ${token}` } };
}
async function cachedFetchJson(url, headers, ttl) {
const cache = globalThis.caches?.default;
const cacheKey = new Request(`https://cache.asbard.internal/${encodeURIComponent(url.replace(/api_key=[^&]+/, ""))}`);
if (cache) {
try {
const hit = await cache.match(cacheKey);
if (hit)
return hit.json();
}
catch { }
}
const res = await fetch(url, { headers: { accept: "application/json", ...headers } });
if (!res.ok) {
if (res.status === 401)
throw new ProviderError("TMDB rejected the API token.");
if (res.status === 404)
throw new ProviderError("TMDB has no movie with that id.");
throw new ProviderError(`TMDB request failed (${res.status}).`);
}
const data = await res.json();
if (cache) {
await cache
.put(cacheKey, new Response(JSON.stringify(data), {
headers: { "content-type": "application/json", "cache-control": `max-age=${ttl}` },
}))
.catch(() => { });
}
return data;
}
function buildUrl(path, params, auth) {
const qs = new URLSearchParams(params).toString();
return `${API}${path}?${[qs, auth.query].filter(Boolean).join("&")}`;
}
function posterUrl(path, size = "w500") {
return path ? `${IMG}/${size}${path}` : null;
}
async function searchMovies(query, env, { year, limit = 8 } = {}) {
const auth = authFor(env.TMDB_TOKEN);
const params = { query, include_adult: "false", language: "en-US", page: "1" };
if (year)
params.year = String(year);
const data = await cachedFetchJson(buildUrl("/search/movie", params, auth), auth.headers, SEARCH_TTL);
return (data.results || []).slice(0, limit).map((m) => ({
id: m.id,
title: m.title,
year: m.release_date ? Number(m.release_date.slice(0, 4)) : null,
poster_thumb: posterUrl(m.poster_path, "w185"),
overview: truncate(m.overview, 160),
popularity: Math.round(m.popularity || 0),
}));
}
async function movieDetails(id, env) {
const auth = authFor(env.TMDB_TOKEN);
const data = await cachedFetchJson(buildUrl(`/movie/${encodeURIComponent(id)}`, { language: "en-US", append_to_response: "videos" }, auth), auth.headers, DETAILS_TTL);
return {
tmdb_id: data.id,
title: data.title,
year: data.release_date ? Number(data.release_date.slice(0, 4)) : null,
overview: truncate(data.overview, 420),
runtime: data.runtime || null,
genres: (data.genres || []).map((g) => g.name).slice(0, 3),
poster_url: posterUrl(data.poster_path, "w500"),
backdrop_url: posterUrl(data.backdrop_path, "w780"),
trailer_url: pickTrailer(data.videos?.results || []),
tmdb_url: `https://www.themoviedb.org/movie/${data.id}`,
};
}
function pickTrailer(videos) {
const yt = videos.filter((v) => v.site === "YouTube" && v.key);
const score = (v) => (v.type === "Trailer" ? 4 : v.type === "Teaser" ? 2 : 0) + (v.official ? 1 : 0);
const best = yt.sort((a, b) => score(b) - score(a))[0];
return best ? `https://www.youtube.com/watch?v=${best.key}` : null;
}
function truncate(s, n) {
if (!s)
return "";
return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}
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
const movieNight = {
type: "movie-night",
label: "Movie night",
description: "Plan a movie night together: pick a date everyone can make, nominate movies (posters, trailers and descriptions are pulled in automatically), vote, and lock in the pick.",
initialFields() {
return { seq: 0, date_options: [], nominations: [], decision: null, notes: [] };
},
providers: {
movies: {
description: "Search movies by title (TMDB). Returns candidates with tmdb_id, title, year, a short overview and a poster thumbnail. Use the tmdb_id with the `nominate` operation. Add a year to the query results by passing options.year when the person gave one.",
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
if (f.date_options.length === before)
throw new UserError(`${date} is not a date option.`);
if (f.decision?.date === date)
f.decision.date = null;
return { summary: `removed date option ${pretty(date)}` };
},
},
set_availability: {
description: "Record which dates the acting person can make. Dates that aren't options yet are added. With replace=true (default) the person is marked unavailable on every date not listed — use that when they state their availability. Use replace=false to add dates to what they already said (\"I can also do Friday\"). Use unavailable_dates for \"I can't do Thursday anymore\".",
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
if (!available.length && !unavailable.length)
throw new UserError("Give available_dates and/or unavailable_dates.");
for (const date of available) {
if (!f.date_options.some((d) => d.date === date))
f.date_options.push({ date, available: [] });
}
for (const opt of f.date_options) {
const has = opt.available.includes(pid);
const shouldHave = available.includes(opt.date) || (!replace && has && !unavailable.includes(opt.date));
if (shouldHave && !has)
opt.available.push(pid);
if (!shouldHave && has)
opt.available = opt.available.filter((p) => p !== pid);
}
sortDates(f);
doc.participants[pid].responded_dates = true;
const parts = [];
if (available.length)
parts.push(`can do ${available.map(pretty).join(" or ")}`);
if (unavailable.length)
parts.push(`can't do ${unavailable.map(pretty).join(" or ")}`);
return { summary: parts.join("; ") };
},
},
nominate: {
description: "Nominate movies. Prefer {tmdb_id} from a `movies` search; {title, year} also works and is resolved to the best match. Poster, trailer, runtime and description are filled in automatically. Nominating counts as the nominator's vote. Already-nominated movies are skipped.",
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
resolved.push({ tmdb_id: ref.tmdb_id, title: null, year: null });
continue;
}
const results = await searchMovies(ref.title, ctx.env, { year: ref.year, limit: 3 });
const pick = results[0];
if (!pick)
missing.push(ref.year ? `${ref.title} (${ref.year})` : ref.title);
else
resolved.push({ tmdb_id: pick.id, title: pick.title, year: pick.year });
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
if (skipped.length)
summary += ` (already nominated: ${skipped.join(", ")})`;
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
if (f.decision?.nomination_id === nomination_id)
f.decision.nomination_id = null;
return { summary: `withdrew ${n.movie.title || nomination_id}` };
},
},
vote: {
description: "Vote for nominations (approval voting: one vote per movie per person). replace=true clears the person's other votes first — use it when they give their full list of picks.",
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
if (replace)
for (const n of f.nominations)
n.votes = n.votes.filter((p) => p !== pid);
for (const n of targets)
if (!n.votes.includes(pid))
n.votes.push(pid);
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
for (const n of targets)
n.votes = n.votes.filter((p) => p !== pid);
return { summary: `removed vote from ${targets.map((n) => n.movie.title || n.id).join(", ")}` };
},
},
decide: {
description: "Lock in the final date and/or movie. Only do this when the person explicitly asks to decide. Pass clear=true to undo the decision.",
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
if (!date && !nomination_id)
throw new UserError("Give a date and/or nomination_id.");
if (date && !f.date_options.some((d) => d.date === date))
throw new UserError(`${date} is not a date option.`);
const n = nomination_id ? findNomination(f, nomination_id) : null;
f.decision = {
date: date ?? f.decision?.date ?? null,
nomination_id: n ? n.id : f.decision?.nomination_id ?? null,
by: ctx.actor?.pid ?? null,
};
const parts = [];
if (date)
parts.push(pretty(date));
if (n)
parts.push(n.movie.title || n.id);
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
async enrich(task, env) {
if (task.kind !== "movie_details")
return null;
try {
const details = await movieDetails(task.tmdb_id, env);
return (doc) => {
const n = doc.fields.nominations.find((x) => x.id === task.nomination_id);
if (!n)
return null;
n.movie = details;
n.status = "ready";
return `filled in details for ${details.title}`;
};
}
catch (err) {
return (doc) => {
const n = doc.fields.nominations.find((x) => x.id === task.nomination_id);
if (!n)
return null;
n.status = "error";
n.error = String(err.message || err);
return null;
};
}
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
votes: names(pids.filter((p) => !doc.participants[p].responded_votes && !f.nominations.some((n) => n.votes.includes(p)))),
};
return { leaderboard, best_dates, waiting_on };
},
markdown(doc, view) {
const f = doc.fields;
const name = (pid) => doc.participants[pid]?.name || "someone";
const lines = [];
if (f.decision && (f.decision.date || f.decision.nomination_id)) {
const n = f.nominations.find((x) => x.id === f.decision.nomination_id);
lines.push(`**Decided:** ${f.decision.date ? pretty(f.decision.date) : "date TBD"} — ${n ? `${n.movie.title}${n.movie.year ? ` (${n.movie.year})` : ""}` : "movie TBD"}`, "");
}
lines.push("## Dates");
if (!view.best_dates.length)
lines.push("_No dates yet._");
for (const d of view.best_dates) {
lines.push(`- ${pretty(d.date)} — ${d.available} available${d.everyone ? " (everyone!)" : ""}${d.who.length ? `: ${d.who.join(", ")}` : ""}`);
}
lines.push("", "## Nominations (most votes first)");
if (!f.nominations.length)
lines.push("_No movies nominated yet._");
for (const row of view.leaderboard) {
const n = f.nominations.find((x) => x.id === row.id);
const m = n.movie;
const meta = [m.year, m.runtime ? `${m.runtime} min` : null, ...(m.genres || [])].filter(Boolean).join(" · ");
lines.push(`- **[${n.id}] ${m.title || `TMDB #${n.tmdb_id}`}**${meta ? ` — ${meta}` : ""}`);
lines.push(`  - ${row.votes} vote(s): ${row.voters.join(", ")} · nominated by ${name(n.by)}`);
if (m.overview)
lines.push(`  - ${m.overview}`);
if (m.trailer_url)
lines.push(`  - Trailer: ${m.trailer_url}`);
if (n.status === "loading")
lines.push("  - _details loading…_");
}
if (f.notes.length) {
lines.push("", "## Notes");
for (const note of f.notes)
lines.push(`- ${name(note.by)}: ${note.text}`);
}
const w = view.waiting_on;
if (w.dates.length || w.votes.length) {
lines.push("", "## Waiting on");
if (w.dates.length)
lines.push(`- Availability: ${w.dates.join(", ")}`);
if (w.votes.length)
lines.push(`- Votes: ${w.votes.join(", ")}`);
}
return lines.join("\n");
},
};
function requireActor(ctx) {
const pid = ctx.actor?.pid;
if (!pid) {
throw new UserError("This edit needs to know who is making it. Use the person's personal link (it has ?p=…), or call the `join` operation with their name first.", 403);
}
return pid;
}
function findNomination(f, id) {
const n = f.nominations.find((x) => x.id === id);
if (!n)
throw new UserError(`No nomination with id ${id}. Current ids: ${f.nominations.map((x) => x.id).join(", ") || "none"}.`);
return n;
}
function sortDates(f) {
f.date_options.sort((a, b) => a.date.localeCompare(b.date));
}
function pretty(date) {
return `${weekdayOf(date).slice(0, 3)} ${date}`;
}
const TYPES = {
[movieNight.type]: movieNight,
};
function getType(type) {
return TYPES[type] || null;
}
const ACTIVITY_LIMIT = 100;
const ENGINE_OPS = {
join: {
description: "Add the acting person to this document by name. Only needed when the link has no ?p= personal token. Returns their personal link — tell the person to use that link from now on. Later operations in the same call act as this person.",
params: { type: "object", required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 60 } } },
},
};
function createDoc({ type, title, timezone = "America/Chicago", creatorName, now = new Date().toISOString() }) {
const def = getType(type);
if (!def)
throw new UserError(`Unknown document type "${type}".`);
const doc = {
type,
title: title || def.label,
timezone,
created_at: now,
version: 1,
participants: {},
fields: def.initialFields(),
activity: [],
};
const secrets = { tokens: {} };
let creatorToken = null;
if (creatorName) {
creatorToken = addParticipant(doc, secrets, creatorName, now).token;
log(doc, { name: creatorName, via: "web" }, `created the ${def.label.toLowerCase()}`, now);
}
return { doc, secrets, creatorToken };
}
function addParticipant(doc, secrets, name, now) {
const clean = name.trim();
const taken = Object.values(doc.participants).some((p) => p.name.toLowerCase() === clean.toLowerCase());
if (taken) {
throw new UserError(`Someone named "${clean}" is already in this document. If that's this person, use their personal link (it ends in ?p=…). Otherwise join with a different name, like "${clean} B."`, 409);
}
const pid = `p${Object.keys(doc.participants).length + 1}_${randomId(4)}`;
const token = randomId(16);
doc.participants[pid] = { name: clean, joined_at: now };
secrets.tokens[token] = pid;
return { pid, token };
}
function resolveActor(doc, secrets, token) {
if (!token)
return null;
const pid = secrets.tokens[token];
if (!pid || !doc.participants[pid])
return null;
return { pid, name: doc.participants[pid].name };
}
function listOperations(type) {
const def = getType(type);
const all = { ...ENGINE_OPS, ...def.operations };
return Object.entries(all).map(([name, op]) => ({ name, description: op.description, params: op.params }));
}
function listProviders(type) {
const def = getType(type);
return Object.entries(def.providers || {}).map(([name, p]) => ({ name, description: p.description }));
}
async function runOperations(getState, ops, opts) {
const def = getType(getState().doc.type);
const now = opts.now || new Date().toISOString();
if (!Array.isArray(ops) || ops.length === 0)
throw new UserError("operations must be a non-empty array.");
if (ops.length > 25)
throw new UserError("At most 25 operations per call.");
const all = { ...ENGINE_OPS, ...def.operations };
ops.forEach((o, i) => {
const spec = all[o?.op];
if (!spec) {
throw new UserError(`Operation ${i + 1}: unknown op "${o?.op}". Allowed: ${Object.keys(all).join(", ")}.`);
}
const errors = validate(spec.params, o.params ?? {}, `operations[${i}].params`);
if (errors.length)
throw new UserError(`Operation ${i + 1} (${o.op}): ${errors.join("; ")}`);
});
const prepared = [];
for (const [i, o] of ops.entries()) {
const spec = all[o.op];
try {
prepared.push(spec.prepare ? await spec.prepare(o.params ?? {}, { env: opts.env, now }) : o.params ?? {});
}
catch (err) {
throw asUserError(err, `Operation ${i + 1} (${o.op})`);
}
}
const state = getState();
const doc = structuredClone(state.doc);
const secrets = structuredClone(state.secrets);
let actor = resolveActor(doc, secrets, opts.token);
const results = [];
const enrich = [];
let joined = null;
for (const [i, o] of ops.entries()) {
const params = prepared[i];
try {
if (o.op === "join") {
if (actor)
throw new UserError(`Already acting as ${actor.name}; no need to join.`);
const { pid, token } = addParticipant(doc, secrets, params.name, now);
actor = { pid, name: doc.participants[pid].name };
joined = { pid, token, name: actor.name };
const summary = "joined";
log(doc, { ...actor, via: opts.via, agent: opts.agent }, summary, now);
results.push({ op: "join", summary });
continue;
}
const ctx = { actor, env: opts.env, now, via: opts.via };
const out = def.operations[o.op].apply(doc, params, ctx) || {};
if (out.enrich)
enrich.push(...out.enrich);
log(doc, { ...(actor || { name: "Someone" }), via: opts.via, agent: opts.agent }, out.summary || o.op, now);
results.push({ op: o.op, summary: out.summary || o.op });
}
catch (err) {
throw asUserError(err, `Operation ${i + 1} (${o.op})`);
}
}
doc.version = state.doc.version + 1;
return { doc, secrets, results, enrich, joined, actor };
}
function applyEnrichment(doc, applyFn, now = new Date().toISOString()) {
if (!applyFn)
return false;
const summary = applyFn(doc);
doc.version += 1;
if (summary)
log(doc, { name: "asbard", via: "system" }, summary, now);
return true;
}
function viewOf(doc) {
return getType(doc.type).view(doc);
}
function publicDoc(doc, { actor = null } = {}) {
return {
type: doc.type,
title: doc.title,
timezone: doc.timezone,
today: todayIn(doc.timezone),
version: doc.version,
you: actor ? { participant_id: actor.pid, name: actor.name } : null,
participants: Object.entries(doc.participants).map(([id, p]) => ({ id, name: p.name })),
fields: doc.fields,
view: viewOf(doc),
activity: doc.activity.slice(-20).reverse(),
};
}
function markdownOf(doc, { url } = {}) {
const def = getType(doc.type);
const today = todayIn(doc.timezone);
const people = Object.values(doc.participants).map((p) => p.name);
const head = [
`# ${doc.title}`,
"",
`_${def.label} on asbard · today is ${today.weekday} ${today.date} (${doc.timezone}) · ${people.length ? `people: ${people.join(", ")}` : "no one has joined yet"}_`,
"",
];
const tail = [
"",
"---",
`AI agents: this document is editable through the asbard MCP server at ${url ? new URL(url).origin : "https://asbard.com"}/mcp${url ? ` — pass this URL to its tools: ${url}` : ""}.`,
];
return [...head, def.markdown(doc, viewOf(doc)), ...tail].join("\n");
}
function log(doc, who, summary, now) {
doc.activity.push({
at: now,
name: who.name,
via: who.via || "web",
agent: who.agent || null,
summary,
});
if (doc.activity.length > ACTIVITY_LIMIT)
doc.activity.splice(0, doc.activity.length - ACTIVITY_LIMIT);
}
function asUserError(err, prefix) {
if (err instanceof UserError) {
const e = new UserError(`${prefix}: ${err.message}`, err.status);
return e;
}
if (err?.name === "ProviderError" || err?.constructor?.name === "ProviderError") {
return new UserError(`${prefix}: ${err.message}`, 502);
}
return err;
}
const ENRICH_WAIT_MS = 2500;
class DocObject extends DurableObject {
constructor(ctx, env) {
super(ctx, env);
this.state = null;
ctx.blockConcurrencyWhile(async () => {
const stored = (await ctx.storage.get("state")) || null;
this.state ??= stored;
});
}
async create({ type, title, timezone, creatorName }) {
if (this.state)
throw new UserError("Document already exists.", 409);
const { doc, secrets, creatorToken } = createDoc({ type, title, timezone, creatorName });
this.state = { doc, secrets };
await this.save();
return { creatorToken };
}
exists() {
return !!this.state;
}
read(token) {
this.mustExist();
const actor = resolveActor(this.state.doc, this.state.secrets, token);
return publicDoc(this.state.doc, { actor });
}
markdown(url) {
this.mustExist();
return markdownOf(this.state.doc, { url });
}
async apply({ ops, token, via = "web", agent = null }) {
this.mustExist();
try {
return await this._apply({ ops, token, via, agent });
}
catch (err) {
if (err instanceof UserError)
return { error: err.message, status: err.status };
throw err;
}
}
async _apply({ ops, token, via, agent }) {
const out = await runOperations(() => this.state, ops, { token, via, agent, env: this.env });
this.state = { doc: out.doc, secrets: out.secrets };
await this.save();
this.broadcast();
const def = getType(this.state.doc.type);
let pending = 0;
if (out.enrich.length && def.enrich) {
const jobs = out.enrich.map((task) => def.enrich(task, this.env).then(async (applyFn) => {
if (applyEnrichment(this.state.doc, applyFn)) {
await this.save();
this.broadcast();
}
}));
const all = Promise.allSettled(jobs);
this.ctx.waitUntil(all);
const finished = await Promise.race([all.then(() => true), timeout(ENRICH_WAIT_MS, false)]);
if (!finished)
pending = this.state.doc.fields.nominations?.filter((n) => n.status === "loading").length || 0;
}
const actor = out.joined
? { pid: out.joined.pid, name: out.joined.name }
: resolveActor(this.state.doc, this.state.secrets, token);
return {
ok: true,
results: out.results,
joined: out.joined ? { name: out.joined.name, token: out.joined.token } : null,
still_loading: pending,
document: publicDoc(this.state.doc, { actor }),
};
}
async fetch(request) {
if (request.headers.get("Upgrade") !== "websocket")
return new Response("Expected WebSocket", { status: 426 });
if (!this.state)
return new Response("Not found", { status: 404 });
const token = new URL(request.url).searchParams.get("p") || null;
const pair = new WebSocketPair();
const [client, server] = Object.values(pair);
this.ctx.acceptWebSocket(server);
server.serializeAttachment({ token });
server.send(JSON.stringify({ type: "doc", doc: this.read(token) }));
return new Response(null, { status: 101, webSocket: client });
}
async webSocketMessage(ws, message) {
if (message === "ping")
ws.send("pong");
}
async webSocketClose(ws, code) {
try {
ws.close(code, "bye");
}
catch { }
}
broadcast() {
for (const ws of this.ctx.getWebSockets()) {
try {
const { token } = ws.deserializeAttachment() || {};
ws.send(JSON.stringify({ type: "doc", doc: this.read(token) }));
}
catch { }
}
}
async save() {
await this.ctx.storage.put("state", this.state);
}
mustExist() {
if (!this.state)
throw new UserError("Document not found.", 404);
}
}
const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCTIONS = `asbard hosts collaborative documents (e.g. movie nights) that people and their AI agents edit together.
When the user shares an asbard link, pass the full link — including any ?p=… personal token — as \`url\`.
Workflow: get_document first (it lists the allowed operations, lookups, today's date and who "you" are) → search when you need an id (e.g. a movie) → apply_operations with all the edits for the user's message in one call.
Act only on what the user actually said; never invent votes or availability for other people. Resolve relative dates ("Wednesday") using the document's \`today\`. After editing, tell the user briefly what changed.`;
const URL_PROP = {
type: "string",
description: "The asbard document link exactly as the user gave it, including any ?p=… personal token.",
};
const TOOLS = [
{
name: "get_document",
title: "Read an asbard document",
description: "Read an asbard document from its link. Returns the current content, computed summary (e.g. leading movie, best date), who you are acting as, today's date in the document's timezone, the version, recent activity, and the exact operations and lookups this document type allows. Call this before editing.",
inputSchema: { type: "object", properties: { url: URL_PROP }, required: ["url"] },
annotations: { readOnlyHint: true, openWorldHint: false },
},
{
name: "search",
title: "Look things up for a document",
description: "Run one of the document's lookups (listed by get_document under `lookups`), e.g. provider \"movies\" to find a film's tmdb_id before nominating it. Read-only; does not change the document.",
inputSchema: {
type: "object",
properties: {
url: URL_PROP,
provider: { type: "string", description: "Lookup name, e.g. \"movies\"." },
query: { type: "string", description: "What to search for, e.g. a movie title." },
year: { type: "integer", description: "Optional release year to narrow movie results." },
},
required: ["url", "provider", "query"],
},
annotations: { readOnlyHint: true, openWorldHint: true },
},
{
name: "apply_operations",
title: "Edit an asbard document",
description: "Apply one or more operations to the document, all-or-nothing. Each operation is {op, params}; the allowed ops and their params come from get_document. Edits are attributed to the person behind the link (or to whoever `join`s first in the same call). Returns per-op summaries and the updated document.",
inputSchema: {
type: "object",
properties: {
url: URL_PROP,
operations: {
type: "array",
minItems: 1,
maxItems: 25,
items: {
type: "object",
properties: {
op: { type: "string" },
params: { type: "object" },
},
required: ["op"],
},
},
base_version: {
type: "integer",
description: "The version you read. Edits still apply if others changed the doc since; the response notes it.",
},
agent_name: {
type: "string",
description: "Your product name for the activity feed, e.g. \"Claude\" or \"ChatGPT\".",
},
},
required: ["url", "operations"],
},
annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
},
{
name: "create_document",
title: "Create an asbard document",
description: `Create a new collaborative document. Types: ${Object.values(TYPES)
.map((t) => `"${t.type}" (${t.description})`)
.join("; ")}. Returns a share link for others and a personal link for the creator.`,
inputSchema: {
type: "object",
properties: {
type: { type: "string", enum: Object.keys(TYPES) },
title: { type: "string" },
your_name: { type: "string", description: "The user's first name, shown to other participants." },
timezone: { type: "string", description: "IANA timezone, e.g. America/Chicago. Defaults to America/Chicago." },
},
required: ["type", "your_name"],
},
annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
},
];
async function handleMcp(request, api) {
if (request.method === "OPTIONS")
return new Response(null, { status: 204, headers: cors() });
if (request.method !== "POST") {
return new Response("This MCP endpoint accepts POST (Streamable HTTP, stateless).", {
status: 405,
headers: { allow: "POST, OPTIONS", ...cors() },
});
}
let body;
try {
body = await request.json();
}
catch {
return rpcResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
}
const origin = new URL(request.url).origin;
if (Array.isArray(body)) {
const out = (await Promise.all(body.map((m) => handleMessage(m, api, origin)))).filter(Boolean);
return out.length ? rpcResponse(out) : new Response(null, { status: 202, headers: cors() });
}
const out = await handleMessage(body, api, origin);
return out ? rpcResponse(out) : new Response(null, { status: 202, headers: cors() });
}
async function handleMessage(msg, api, origin) {
const isNotification = msg?.id === undefined || msg?.id === null;
if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
return isNotification ? null : err(msg?.id ?? null, -32600, "Invalid Request");
}
if (isNotification)
return null;
const { id, method, params = {} } = msg;
switch (method) {
case "initialize": {
const requested = params.protocolVersion;
const protocolVersion = SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0];
return ok(id, {
protocolVersion,
capabilities: { tools: { listChanged: false } },
serverInfo: { name: "asbard", title: "asbard", version: "0.1.0" },
instructions: INSTRUCTIONS,
});
}
case "ping":
return ok(id, {});
case "tools/list":
return ok(id, { tools: TOOLS });
case "tools/call":
return ok(id, await callTool(params.name, params.arguments || {}, api, origin));
case "resources/list":
return ok(id, { resources: [] });
case "prompts/list":
return ok(id, { prompts: [] });
default:
return err(id, -32601, `Method not found: ${method}`);
}
}
async function callTool(name, args, api, origin) {
try {
switch (name) {
case "get_document": {
const ref = parseDocUrl(args.url);
const doc = await api.read(ref);
return toolResult({
url: shareUrl(origin, ref),
document: doc,
operations: api.operations(doc.type),
lookups: api.providers(doc.type),
markdown: await api.markdown(ref, shareUrl(origin, ref)),
note: doc.you
? `You are acting as ${doc.you.name}.`
: "This link has no personal token, so edits need a `join` op with the user's name first (it returns their personal link).",
});
}
case "search": {
const ref = parseDocUrl(args.url);
const results = await api.search(ref, args.provider, args.query, { year: args.year });
return toolResult({ provider: args.provider, query: args.query, results });
}
case "apply_operations": {
const ref = parseDocUrl(args.url);
const out = await api.apply(ref, {
ops: args.operations,
token: ref.token,
via: "agent",
agent: typeof args.agent_name === "string" ? args.agent_name.slice(0, 40) : null,
});
if (out.error)
return toolResult({ error: out.error }, true);
const result = {
results: out.results,
version: out.document.version,
document: out.document,
};
if (out.joined) {
result.personal_link = `${shareUrl(origin, ref)}?p=${out.joined.token}`;
result.tell_the_user = `You joined as ${out.joined.name}. Use this personal link from now on: ${result.personal_link}`;
}
if (out.still_loading)
result.note = `${out.still_loading} item(s) are still loading details; they will fill in on their own.`;
if (args.base_version && args.base_version < out.document.version - 1) {
result.note = [result.note, "Others edited the document since you read it; your edits were applied on top."]
.filter(Boolean)
.join(" ");
}
return toolResult(result);
}
case "create_document": {
const out = await api.create({
type: args.type,
title: args.title,
creatorName: args.your_name,
timezone: args.timezone,
});
const url = shareUrl(origin, out.ref);
return toolResult({
share_link: url,
personal_link: `${url}?p=${out.creatorToken}`,
tell_the_user: `Created! Share ${url} with friends (each joins with their own name). Your personal link: ${url}?p=${out.creatorToken}`,
});
}
default:
return toolResult({ error: `Unknown tool ${name}` }, true);
}
}
catch (e) {
return toolResult({ error: e.message || String(e) }, true);
}
}
function parseDocUrl(input) {
if (typeof input !== "string" || !input.trim())
throw new Error("url is required.");
let s = input.trim();
if (!/^https?:\/\//i.test(s)) {
const first = s.replace(/^\/+/, "").split("/")[0];
s = first.includes(".") ? `https://${s}` : `https://asbard.com/${s.replace(/^\/+/, "")}`;
}
let u;
try {
u = new URL(s);
}
catch {
throw new Error(`Not a valid asbard link: ${input}`);
}
const m = u.pathname.match(/^\/([A-Za-z0-9]{3,32})\/([A-Za-z0-9]{3,32})(?:\.md)?\/?$/);
if (!m)
throw new Error(`Not an asbard document link: ${input}. Expected something like https://<host>/AbC123/xYz78901`);
return { space: m[1], doc: m[2], key: `${m[1]}/${m[2]}`, token: u.searchParams.get("p") || null };
}
function shareUrl(origin, ref) {
return `${origin}/${ref.space}/${ref.doc}`;
}
function toolResult(data, isError = false) {
return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], isError };
}
function ok(id, result) {
return { jsonrpc: "2.0", id, result };
}
function err(id, code, message) {
return { jsonrpc: "2.0", id, error: { code, message } };
}
function rpcResponse(payload) {
return new Response(JSON.stringify(payload), {
status: 200,
headers: { "content-type": "application/json", ...cors() },
});
}
function cors() {
return {
"access-control-allow-origin": "*",
"access-control-allow-methods": "POST, OPTIONS",
"access-control-allow-headers": "content-type, mcp-protocol-version, mcp-session-id, authorization",
};
}
const TMDB_NOTICE = "This product uses the TMDB API but is not endorsed or certified by TMDB.";
function shell({ title, head = "", body }) {
return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/app.css">
${head}
</head>
<body>
${body}
</body>
</html>`;
}
function landingPage(types, origin = "https://asbard.com") {
const options = types.map((t) => `<option value="${t.type}">${escapeHtml(t.label)}</option>`).join("");
return shell({
title: "asbard — plan things together, with your AI",
head: `<meta name="description" content="Collaborative documents that you, your friends and your AI agents edit together.">`,
body: `<main class="wrap landing">
<p class="brand">asbard</p>
<h1>Plan things together.<br><span>Let your AI do the typing.</span></h1>
<p class="lede">Start a doc, send the link to friends, and tell Claude or ChatGPT things like
“I can do Wednesday or Thursday, and here are my top five movies.” It updates the doc for you.</p>
<form id="create" class="card create">
<label>What are you planning?
<select name="type">${options}</select>
</label>
<label>Title
<input name="title" placeholder="Friday movie night" maxlength="120">
</label>
<label>Your name
<input name="name" placeholder="Dane" required maxlength="60">
</label>
<button type="submit">Create</button>
<p class="err" hidden></p>
</form>
<section class="how">
<h2>Using an AI agent</h2>
<ol>
<li>Add <code>${escapeHtml(origin)}/mcp</code> as a custom connector in Claude (or an MCP app in ChatGPT).</li>
<li>Paste your personal doc link into the chat.</li>
<li>Say what you want. The agent reads the doc, looks things up, and makes the edits.</li>
</ol>
</section>
</main>
<script>
document.getElementById("create").addEventListener("submit", async (e) => {
e.preventDefault();
const f = new FormData(e.target);
const err = e.target.querySelector(".err");
err.hidden = true;
const res = await fetch("/api/docs", {
method: "POST",
headers: { "content-type": "application/json" },
body: JSON.stringify({
type: f.get("type"), title: f.get("title"), name: f.get("name"),
timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
}),
});
const data = await res.json();
if (!res.ok) { err.textContent = data.error; err.hidden = false; return; }
location.href = data.personal_url;
});
</script>`,
});
}
function docPage({ doc, markdown, shareUrl, origin }) {
const boot = JSON.stringify({ doc, shareUrl, origin }).replace(/</g, "\\u003c");
return shell({
title: `${doc.title} · asbard`,
head: `<link rel="alternate" type="text/markdown" href="${escapeHtml(shareUrl)}.md">
<meta name="description" content="${escapeHtml(doc.title)} — a collaborative ${escapeHtml(doc.type)} on asbard. AI agents: edit via the MCP server at ${escapeHtml(origin)}/mcp">`,
body: `<main id="app" class="wrap">
<h1>${escapeHtml(doc.title)}</h1>
<pre class="md">${escapeHtml(markdown)}</pre>
</main>
<footer class="wrap foot">
<p>AI agents: read this doc as text at <a href="${escapeHtml(shareUrl)}.md">${escapeHtml(shareUrl)}.md</a> and edit it through the MCP server at <code>${escapeHtml(origin)}/mcp</code>.</p>
<p class="tmdb">Movie data and images from <a href="https://www.themoviedb.org/" rel="noopener">TMDB</a>. ${TMDB_NOTICE}</p>
</footer>
<script>window.__ASBARD__ = ${boot};</script>
<script type="module" src="/app.js"></script>`,
});
}
const LLMS_TXT = `# asbard
> Collaborative documents (movie nights, more coming) that people and their AI agents edit together.
## For AI agents
- MCP server (Streamable HTTP, no sign-in): {origin}/mcp
- Tools: get_document(url), search(url, provider, query), apply_operations(url, operations), create_document(type, your_name)
- Any document link {origin}/<space>/<doc> can be read as markdown at {origin}/<space>/<doc>.md
- Links ending in ?p=<token> are personal: edits made with them are attributed to that person.
`;
const APP_CSS = `
:root{--bg:#101014;--panel:#18181f;--line:#2a2a35;--ink:#ecebf3;--mute:#9a98ab;--accent:#ffb547;--good:#5ad19a;--bad:#ff6b6b;--r:14px;
font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(1200px 600px at 20% -10%,#2a1f3d 0,transparent 60%),var(--bg);color:var(--ink);line-height:1.45}
a{color:var(--accent)}code{background:#23232d;padding:2px 6px;border-radius:6px;font-size:.9em}
.wrap{max-width:980px;margin:0 auto;padding:20px}
h1{font-size:clamp(1.7rem,4vw,2.6rem);line-height:1.1;margin:.2em 0 .4em;letter-spacing:-.02em}
h2{font-size:1.05rem;text-transform:uppercase;letter-spacing:.08em;color:var(--mute);margin:28px 0 10px}
.brand{font-weight:800;letter-spacing:.2em;text-transform:uppercase;color:var(--accent);margin:0}
.landing h1 span{color:var(--mute)}.lede{color:var(--mute);max-width:620px;font-size:1.08rem}
.card{background:var(--panel);border:1px solid var(--line);border-radius:var(--r);padding:16px}
.create{display:grid;gap:12px;max-width:420px;margin:24px 0}
label{display:grid;gap:6px;font-size:.9rem;color:var(--mute)}
input,select,textarea{background:#0f0f14;border:1px solid var(--line);color:var(--ink);border-radius:10px;padding:10px 12px;font:inherit}
input:focus,select:focus,textarea:focus{outline:2px solid var(--accent);outline-offset:0;border-color:transparent}
button{background:var(--accent);color:#1b1206;border:0;border-radius:10px;padding:10px 14px;font:inherit;font-weight:700;cursor:pointer}
button.ghost{background:transparent;color:var(--ink);border:1px solid var(--line);font-weight:500}
button.on{background:var(--good);color:#06160e}button:disabled{opacity:.5;cursor:default}
.err{color:var(--bad)}.muted{color:var(--mute)}.small{font-size:.85rem}
.md{white-space:pre-wrap;font:inherit;color:var(--mute)}
.top{display:flex;flex-wrap:wrap;gap:12px;align-items:end;justify-content:space-between}
.people{display:flex;flex-wrap:wrap;gap:6px}.chip{background:#23232d;border:1px solid var(--line);border-radius:999px;padding:3px 10px;font-size:.85rem}
.chip.me{border-color:var(--accent);color:var(--accent)}
.banner{background:linear-gradient(90deg,#3a2a0e,#2a1f3d);border:1px solid #5b4416;border-radius:var(--r);padding:14px 16px;margin:12px 0;font-size:1.1rem}
.join{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:12px 0}
.dates{display:grid;gap:8px}
.date{display:grid;grid-template-columns:1fr auto;gap:10px;align-items:center;padding:12px 14px}
.date.best{border-color:var(--good)}.date .who{color:var(--mute);font-size:.85rem}
.bar{height:6px;background:#23232d;border-radius:4px;overflow:hidden;margin-top:6px}.bar i{display:block;height:100%;background:var(--good)}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}
.search{position:relative;max-width:520px}
.results{position:absolute;z-index:5;left:0;right:0;top:calc(100% + 4px);background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.result{display:flex;gap:10px;align-items:center;padding:8px 10px;cursor:pointer;width:100%;background:none;color:var(--ink);border-radius:0;font-weight:400;text-align:left}
.result:hover,.result:focus{background:#23232d}.result img{width:34px;height:51px;object-fit:cover;border-radius:4px;background:#23232d}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:14px;margin-top:14px}
.movie{padding:0;overflow:hidden;display:flex;flex-direction:column}
.movie .poster{aspect-ratio:2/3;background:#23232d center/cover no-repeat;position:relative}
.movie .poster.loading{background:linear-gradient(100deg,#23232d 30%,#2e2e3a 50%,#23232d 70%);background-size:300% 100%;animation:sh 1.2s infinite}
@keyframes sh{to{background-position:-150% 0}}
.movie .rank{position:absolute;top:8px;left:8px;background:#000c;border-radius:999px;padding:2px 9px;font-weight:800;font-size:.85rem}
.movie .body{padding:12px;display:grid;gap:6px;flex:1}
.movie h3{margin:0;font-size:1.02rem;line-height:1.2}.movie .meta{color:var(--mute);font-size:.8rem}
.movie .ov{color:var(--mute);font-size:.85rem;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.movie .actions{display:flex;gap:6px;flex-wrap:wrap;padding:0 12px 12px}
.movie .actions button,.movie .actions a{padding:7px 10px;font-size:.85rem}
.movie.picked{outline:2px solid var(--accent)}
a.btn{display:inline-block;border:1px solid var(--line);border-radius:10px;color:var(--ink);text-decoration:none}
.notes,.activity{display:grid;gap:6px;padding:0;list-style:none;margin:0}
.activity li{font-size:.88rem;color:var(--mute)}.activity b{color:var(--ink);font-weight:600}
.agent{color:var(--accent)}
.share{display:grid;gap:10px}.share input{width:100%}
.toast{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);background:#3a1414;border:1px solid var(--bad);padding:10px 14px;border-radius:10px;max-width:90vw}
.live{font-size:.75rem;color:var(--mute)}.live.on::before{content:"● ";color:var(--good)}
.foot{color:var(--mute);font-size:.8rem}.tmdb img{vertical-align:middle;margin-right:4px}
`;
const APP_JS = `
const boot = window.__ASBARD__;
const path = location.pathname.replace(/\\/$/, "");
const tokenKey = "asbard:" + path;
let token = new URLSearchParams(location.search).get("p");
if (token) localStorage.setItem(tokenKey, token);
else if ((token = localStorage.getItem(tokenKey))) history.replaceState(null, "", path + "?p=" + token);
let doc = boot.doc;
let live = false;
const app = document.getElementById("app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const wk = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const ago = (iso) => { const s = (Date.now() - new Date(iso)) / 1000; if (s < 60) return "just now"; if (s < 3600) return Math.floor(s / 60) + "m ago"; if (s < 86400) return Math.floor(s / 3600) + "h ago"; return Math.floor(s / 86400) + "d ago"; };
async function send(ops) {
const res = await fetch("/api/d" + path + "/ops", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ops, p: token }) });
const data = await res.json();
if (!res.ok || data.error) { toast(data.error || "Something went wrong"); return null; }
if (data.joined) {
token = data.joined.token;
localStorage.setItem(tokenKey, token);
history.replaceState(null, "", path + "?p=" + token);
connect(true);
}
doc = data.document; render();
return data;
}
function toast(msg) {
const t = document.createElement("div"); t.className = "toast"; t.textContent = msg;
document.body.appendChild(t); setTimeout(() => t.remove(), 4000);
}
let ws, retry = 0, pinger;
function connect(force) {
if (ws && force) { ws.onclose = null; ws.close(); }
const u = location.origin.replace(/^http/, "ws") + path + "/ws" + (token ? "?p=" + encodeURIComponent(token) : "");
ws = new WebSocket(u);
ws.onopen = () => { live = true; retry = 0; render(); clearInterval(pinger); pinger = setInterval(() => ws.readyState === 1 && ws.send("ping"), 30000); };
ws.onmessage = (e) => { if (e.data === "pong") return; const m = JSON.parse(e.data); if (m.type === "doc" && m.doc.version >= doc.version) { doc = m.doc; render(); } };
ws.onclose = () => { live = false; render(); setTimeout(() => connect(), Math.min(15000, 1000 * 2 ** retry++)); };
}
function render() {
const f = doc.fields, v = doc.view, me = doc.you?.participant_id;
const name = (pid) => doc.participants.find((p) => p.id === pid)?.name || "someone";
const decided = f.decision && (f.decision.date || f.decision.nomination_id);
const picked = f.nominations.find((n) => n.id === f.decision?.nomination_id);
const focus = document.activeElement?.id;
const searchVal = document.getElementById("q")?.value || "";
app.innerHTML = \`
<div class="top">
<div>
<p class="brand"><a href="/" style="color:inherit;text-decoration:none">asbard</a> · movie night</p>
<h1>\${esc(doc.title)}</h1>
<div class="people">\${doc.participants.map((p) => \`<span class="chip \${p.id === me ? "me" : ""}">\${esc(p.name)}\${p.id === me ? " (you)" : ""}</span>\`).join("") || '<span class="muted small">No one yet</span>'}</div>
</div>
<span class="live \${live ? "on" : ""}">\${live ? "live" : "connecting…"}</span>
</div>
\${decided ? \`<div class="banner">🍿 \${f.decision.date ? "<b>" + wk(f.decision.date) + "</b>" : "Date TBD"} — \${picked ? "<b>" + esc(picked.movie.title) + "</b>" : "movie TBD"}</div>\` : ""}
\${me ? "" : \`<form class="join card" id="join"><span>Join to add your dates and picks:</span><input name="name" placeholder="Your name" required maxlength="60"><button>Join</button></form>\`}
<h2>When</h2>
<div class="dates">
\${v.best_dates.map((d, i) => {
const opt = f.date_options.find((o) => o.date === d.date);
const mine = me && opt.available.includes(me);
const pct = doc.participants.length ? Math.round(100 * d.available / doc.participants.length) : 0;
return \`<div class="card date \${i === 0 && d.available ? "best" : ""}">
<div><b>\${wk(d.date)}</b> <span class="muted small">\${d.available}/\${doc.participants.length} \${d.everyone ? "· everyone!" : ""}</span>
<div class="who">\${esc(d.who.join(", ")) || "no one yet"}</div>
<div class="bar"><i style="width:\${pct}%"></i></div></div>
<div class="row" style="margin:0">
\${me ? \`<button class="\${mine ? "on" : "ghost"}" data-avail="\${d.date}">\${mine ? "I'm in ✓" : "I can"}</button>\` : ""}
\${me ? \`<button class="ghost" data-pickdate="\${d.date}" title="Lock in this date">Pick</button>\` : ""}
</div>
</div>\`;
}).join("") || '<p class="muted">No dates yet.</p>'}
</div>
\${me ? \`<form class="row" id="adddate"><input type="date" name="date" required><button class="ghost">Add date</button></form>\` : ""}
<h2>What</h2>
\${me ? \`<div class="search"><input id="q" placeholder="Search a movie to nominate…" autocomplete="off" value="\${esc(searchVal)}" style="width:100%"><div class="results" id="results" hidden></div></div>\` : ""}
<div class="grid">
\${v.leaderboard.map((row, i) => {
const n = f.nominations.find((x) => x.id === row.id), m = n.movie;
const voted = me && n.votes.includes(me);
const meta = [m.year, m.runtime ? m.runtime + " min" : null, ...(m.genres || [])].filter(Boolean).join(" · ");
return \`<article class="card movie \${picked?.id === n.id ? "picked" : ""}">
<div class="poster \${n.status === "loading" ? "loading" : ""}" style="\${m.poster_url ? "background-image:url('" + esc(m.poster_url) + "')" : ""}"><span class="rank">\${row.votes} ♥</span></div>
<div class="body">
<h3>\${esc(m.title || "Loading…")}</h3>
<div class="meta">\${esc(meta)}</div>
\${m.overview ? \`<div class="ov">\${esc(m.overview)}</div>\` : ""}
<div class="meta">\${esc(row.voters.join(", "))} · added by \${esc(name(n.by))}</div>
\${n.status === "error" ? \`<div class="err small">\${esc(n.error)}</div>\` : ""}
</div>
<div class="actions">
\${me ? \`<button class="\${voted ? "on" : "ghost"}" data-vote="\${n.id}">\${voted ? "Voted ✓" : "Vote"}</button>\` : ""}
\${m.trailer_url ? \`<a class="btn" href="\${esc(m.trailer_url)}" target="_blank" rel="noopener" style="padding:7px 10px">▶ Trailer</a>\` : ""}
\${me ? \`<button class="ghost" data-pickmovie="\${n.id}">Pick</button>\` : ""}
\${me && n.by === me ? \`<button class="ghost" data-withdraw="\${n.id}" title="Remove">✕</button>\` : ""}
</div>
</article>\`;
}).join("") || '<p class="muted">No movies yet.</p>'}
</div>
<h2>Notes</h2>
<ul class="notes">\${f.notes.map((n) => \`<li class="card">\${esc(n.text)} <span class="muted small">— \${esc(name(n.by))}</span></li>\`).join("") || '<li class="muted">No notes.</li>'}</ul>
\${me ? \`<form class="row" id="addnote"><input name="text" placeholder="Snacks, whose place, start time…" maxlength="1000" style="flex:1" required><button class="ghost">Add</button></form>\` : ""}
<h2>Share</h2>
<div class="card share">
<label>Link for friends<input readonly value="\${esc(boot.shareUrl)}" onclick="this.select()"></label>
\${me ? \`<label>Your personal link — paste it into Claude or ChatGPT (with the asbard connector: <code>\${esc(boot.origin)}/mcp</code>)<input readonly value="\${esc(boot.shareUrl + "?p=" + token)}" onclick="this.select()"></label>\` : ""}
</div>
<h2>Activity</h2>
<ul class="activity">\${doc.activity.map((a) => \`<li><b>\${esc(a.name)}</b>\${a.via === "agent" ? \` <span class="agent">via \${esc(a.agent || "AI")}</span>\` : ""} \${esc(a.summary)} · \${ago(a.at)}</li>\`).join("")}</ul>
\`;
if (focus === "q") { const q = document.getElementById("q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
wire();
}
function wire() {
const f = doc.fields, me = doc.you?.participant_id;
document.getElementById("join")?.addEventListener("submit", (e) => { e.preventDefault(); send([{ op: "join", params: { name: new FormData(e.target).get("name") } }]); });
document.getElementById("adddate")?.addEventListener("submit", (e) => { e.preventDefault(); send([{ op: "add_date_options", params: { dates: [new FormData(e.target).get("date")] } }]); });
document.getElementById("addnote")?.addEventListener("submit", (e) => { e.preventDefault(); send([{ op: "add_note", params: { text: new FormData(e.target).get("text") } }]); });
app.querySelectorAll("[data-avail]").forEach((b) => b.onclick = () => {
const date = b.dataset.avail;
const mine = f.date_options.filter((o) => o.available.includes(me)).map((o) => o.date);
const next = mine.includes(date) ? mine.filter((d) => d !== date) : [...mine, date];
send([next.length ? { op: "set_availability", params: { available_dates: next, replace: true } } : { op: "set_availability", params: { unavailable_dates: [date], replace: false } }]);
});
app.querySelectorAll("[data-vote]").forEach((b) => b.onclick = () => {
const n = f.nominations.find((x) => x.id === b.dataset.vote);
send([{ op: n.votes.includes(me) ? "unvote" : "vote", params: { nomination_ids: [n.id] } }]);
});
app.querySelectorAll("[data-withdraw]").forEach((b) => b.onclick = () => confirm("Remove this nomination?") && send([{ op: "withdraw_nomination", params: { nomination_id: b.dataset.withdraw } }]));
app.querySelectorAll("[data-pickmovie]").forEach((b) => b.onclick = () => send([{ op: "decide", params: { nomination_id: b.dataset.pickmovie } }]));
app.querySelectorAll("[data-pickdate]").forEach((b) => b.onclick = () => send([{ op: "decide", params: { date: b.dataset.pickdate } }]));
const q = document.getElementById("q"), box = document.getElementById("results");
if (!q) return;
let timer;
q.oninput = () => {
clearTimeout(timer);
if (!q.value.trim()) { box.hidden = true; return; }
timer = setTimeout(async () => {
const res = await fetch("/api/d" + path + "/search?provider=movies&q=" + encodeURIComponent(q.value));
const data = await res.json();
if (!res.ok) { toast(data.error); return; }
box.innerHTML = data.results.map((r) => \`<button class="result" data-id="\${r.id}"><img src="\${esc(r.poster_thumb || "")}" alt=""><span><b>\${esc(r.title)}</b> <span class="muted">\${r.year || ""}</span><br><span class="muted small">\${esc(r.overview)}</span></span></button>\`).join("") || '<div class="result muted">No matches</div>';
box.hidden = false;
box.querySelectorAll("[data-id]").forEach((b) => b.onclick = async () => {
box.hidden = true; q.value = "";
await send([{ op: "nominate", params: { movies: [{ tmdb_id: Number(b.dataset.id) }] } }]);
});
}, 250);
};
}
render();
connect();
// Refresh relative times once a minute, but never while someone is typing.
setInterval(() => { if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return; render(); }, 60000);
`;
const DOC_PATH = /^\/([A-Za-z0-9]{3,32})\/([A-Za-z0-9]{3,32})(\.md)?\/?$/;
const WS_PATH = /^\/([A-Za-z0-9]{3,32})\/([A-Za-z0-9]{3,32})\/ws$/;
const API_DOC = /^\/api\/d\/([A-Za-z0-9]{3,32})\/([A-Za-z0-9]{3,32})(\/ops|\/search)?$/;
const __worker = {
async fetch(request, env, ctx) {
const url = new URL(request.url);
const path = url.pathname;
try {
if (path === "/mcp")
return handleMcp(request, makeApi(env));
if (path === "/" && request.method === "GET")
return html(landingPage(Object.values(TYPES), url.origin));
if (path === "/app.js")
return asset(APP_JS, "text/javascript; charset=utf-8");
if (path === "/app.css")
return asset(APP_CSS, "text/css; charset=utf-8");
if (path === "/llms.txt")
return asset(LLMS_TXT.replaceAll("{origin}", url.origin), "text/plain; charset=utf-8");
if (path === "/favicon.ico")
return new Response(null, { status: 204 });
if (path === "/api/docs" && request.method === "POST") {
const body = await request.json();
const api = makeApi(env);
const out = await api.create({
type: body.type,
title: body.title,
creatorName: body.name,
timezone: body.timezone,
});
const share = `${url.origin}/${out.ref.space}/${out.ref.doc}`;
return json({ share_url: share, personal_url: `${share}?p=${out.creatorToken}` });
}
let m = path.match(API_DOC);
if (m) {
const ref = { space: m[1], doc: m[2], key: `${m[1]}/${m[2]}` };
const api = makeApi(env);
if (!m[3] && request.method === "GET")
return json(await api.read({ ...ref, token: url.searchParams.get("p") }));
if (m[3] === "/ops" && request.method === "POST") {
const body = await request.json();
const out = await api.apply(ref, { ops: body.ops, token: body.p || null, via: "web" });
if (out.error)
return json({ error: out.error }, out.status || 400);
return json(out);
}
if (m[3] === "/search" && request.method === "GET") {
const year = url.searchParams.get("year");
const results = await api.search(ref, url.searchParams.get("provider"), url.searchParams.get("q") || "", {
year: year ? Number(year) : undefined,
});
return json({ results });
}
return json({ error: "Not found" }, 404);
}
m = path.match(WS_PATH);
if (m) {
const stub = docStub(env, `${m[1]}/${m[2]}`);
return stub.fetch(request);
}
m = path.match(DOC_PATH);
if (m && request.method === "GET") {
const ref = { space: m[1], doc: m[2], key: `${m[1]}/${m[2]}` };
const stub = docStub(env, ref.key);
if (!(await stub.exists()))
return html(notFoundPage(), 404);
const share = `${url.origin}/${ref.space}/${ref.doc}`;
const md = await stub.markdown(share);
const wantsMarkdown = m[3] || (request.headers.get("accept") || "").includes("text/markdown");
if (wantsMarkdown)
return new Response(md, { headers: { "content-type": "text/markdown; charset=utf-8" } });
const doc = await stub.read(url.searchParams.get("p"));
return html(docPage({ doc, markdown: md, shareUrl: share, origin: url.origin }));
}
return html(notFoundPage(), 404);
}
catch (err) {
const status = err instanceof UserError ? err.status : /not found/i.test(err.message) ? 404 : 500;
if (status === 500)
console.error(err);
return json({ error: err.message || "Something went wrong" }, status);
}
},
};
function docStub(env, key) {
return env.DOCS.get(env.DOCS.idFromName(key));
}
function makeApi(env) {
return {
async read(ref) {
const stub = docStub(env, ref.key);
if (!(await stub.exists()))
throw new UserError("Document not found. Check the link.", 404);
return stub.read(ref.token || null);
},
async markdown(ref, url) {
return docStub(env, ref.key).markdown(url);
},
async apply(ref, { ops, token, via, agent }) {
const stub = docStub(env, ref.key);
if (!(await stub.exists()))
return { error: "Document not found. Check the link.", status: 404 };
return stub.apply({ ops, token, via, agent });
},
async search(ref, providerName, query, options = {}) {
const stub = docStub(env, ref.key);
if (!(await stub.exists()))
throw new UserError("Document not found.", 404);
const { type } = await stub.read(null);
const provider = getType(type).providers?.[providerName];
if (!provider) {
throw new UserError(`No lookup named "${providerName}". Available: ${Object.keys(getType(type).providers || {}).join(", ") || "none"}.`);
}
if (!query.trim())
return [];
return provider.search(query.trim(), env, options);
},
async create({ type, title, creatorName, timezone }) {
if (!getType(type))
throw new UserError(`Unknown type "${type}". Types: ${Object.keys(TYPES).join(", ")}.`);
if (!creatorName || !String(creatorName).trim())
throw new UserError("Your name is required.");
const ref = { space: randomId(6), doc: randomId(10) };
ref.key = `${ref.space}/${ref.doc}`;
const out = await docStub(env, ref.key).create({
type,
title: title ? String(title).slice(0, 120) : undefined,
timezone: validTimezone(timezone) ? timezone : "America/Chicago",
creatorName: String(creatorName).slice(0, 60),
});
return { ref, creatorToken: out.creatorToken };
},
operations: listOperations,
providers: listProviders,
};
}
function validTimezone(tz) {
if (!tz)
return false;
try {
new Intl.DateTimeFormat("en-US", { timeZone: tz });
return true;
}
catch {
return false;
}
}
function html(body, status = 200) {
return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}
function asset(body, type) {
return new Response(body, { headers: { "content-type": type, "cache-control": "public, max-age=300" } });
}
function notFoundPage() {
return `<!doctype html><meta charset="utf-8"><title>Not found · asbard</title><link rel="stylesheet" href="/app.css"><main class="wrap"><h1>Not found</h1><p>That document doesn't exist. <a href="/">Start a new one</a>.</p></main>`;
}
export default __worker;
export { DocObject };
