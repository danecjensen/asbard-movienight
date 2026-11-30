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
const d = await Promise.race([movieDetails(ref.tmdb_id, ctx.env).catch(() => null), timeout(600, null)]);
resolved.push({ tmdb_id: ref.tmdb_id, title: d?.title ?? null, year: d?.year ?? null });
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
const d = new Date(`${date}T12:00:00Z`);
return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).replace(",", "");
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
const ENRICH_WAIT_MS = 2000;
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
function clientMain() {
const boot = window.__ASBARD__;
const path = location.pathname.replace(/\/$/, "");
const tokenKey = "asbard:" + path;
let token = new URLSearchParams(location.search).get("p");
if (token)
localStorage.setItem(tokenKey, token);
else if ((token = localStorage.getItem(tokenKey)))
history.replaceState(null, "", path + "?p=" + token);
let doc = boot.doc;
let live = false;
const open = new Set();
const adding = { date: false, movie: false, note: false };
let drawer = false;
const app = document.getElementById("app");
const CRAYONS = ["#56ABB9", "#E9C959", "#4AA25E", "#C7A1B6", "#EA9D51", "#528BAB", "#EE6B3A", "#BB9030", "#5D6F55", "#754054"];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const d8 = (d) => new Date(d + "T12:00:00Z");
const fmt = (d, o) => d8(d).toLocaleDateString("en-US", { timeZone: "UTC", ...o });
const dowLong = (d) => fmt(d, { weekday: "long" });
const md = (d) => fmt(d, { month: "short", day: "numeric" });
const ago = (iso) => {
const s = (Date.now() - new Date(iso)) / 1000;
if (s < 60)
return "just now";
if (s < 3600)
return Math.floor(s / 60) + " min ago";
if (s < 86400)
return Math.floor(s / 3600) + " h ago";
return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
};
const plural = (n, one, many) => n + "\u00a0" + (n === 1 ? one : many);
const listJoin = (a) => (a.length <= 1 ? a.join("") : a.length === 2 ? a.join(" and ") : a.slice(0, -1).join(", ") + " and " + a.at(-1));
const colorOf = (pid) => CRAYONS[Math.max(0, doc.participants.findIndex((p) => p.id === pid)) % CRAYONS.length];
function initials() {
const out = {};
const firsts = doc.participants.map((p) => (p.name.trim()[0] || "?").toUpperCase());
doc.participants.forEach((p, i) => {
const clash = firsts.filter((f) => f === firsts[i]).length > 1;
out[p.id] = clash ? (p.name.trim().slice(0, 2) || "?").replace(/^./, (c) => c.toUpperCase()) : firsts[i];
});
return out;
}
function markers(onIds, verb) {
const ini = initials();
const names = doc.participants.filter((p) => onIds.includes(p.id)).map((p) => p.name);
return '<span class="pms" role="img" aria-label="' + esc(names.length ? listJoin(names) + " " + verb : "no one yet") + '">' +
doc.participants.map((p) => {
const on = onIds.includes(p.id);
return '<span class="pm' + (on ? " on" : "") + '"' + (on ? ' style="--c:' + colorOf(p.id) + '"' : "") +
' title="' + esc(p.name + (on ? " " + verb : ": not yet")) + '">' + esc(ini[p.id]) + "</span>";
}).join("") + "</span>";
}
async function send(ops) {
const res = await fetch("/api/d" + path + "/ops", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ops, p: token }) });
const data = await res.json().catch(() => ({ error: "The server sent an unreadable reply. Try again." }));
if (!res.ok || data.error) {
toast(data.error || "That didn't save. Try again.");
return null;
}
if (data.joined) {
token = data.joined.token;
localStorage.setItem(tokenKey, token);
history.replaceState(null, "", path + "?p=" + token);
connect(true);
}
doc = data.document;
render();
return data;
}
function toast(msg) {
const t = document.createElement("div");
t.className = "toast";
t.setAttribute("role", "status");
t.textContent = msg;
document.body.appendChild(t);
setTimeout(() => t.remove(), 4000);
}
let ws, retry = 0, pinger;
function connect(force) {
if (ws && force) {
ws.onclose = null;
ws.close();
}
const u = location.origin.replace(/^http/, "ws") + path + "/ws" + (token ? "?p=" + encodeURIComponent(token) : "");
try {
ws = new WebSocket(u);
}
catch {
return;
}
ws.onopen = () => {
live = true;
retry = 0;
renderLive();
clearInterval(pinger);
pinger = setInterval(() => ws.readyState === 1 && ws.send("ping"), 30000);
};
ws.onmessage = (e) => {
if (e.data === "pong")
return;
const m = JSON.parse(e.data);
if (m.type === "doc" && m.doc.version >= doc.version) {
doc = m.doc;
render();
}
};
ws.onclose = () => { live = false; renderLive(); setTimeout(() => connect(), Math.min(15000, 1000 * 2 ** retry++)); };
}
function standings() {
const f = doc.fields, v = doc.view;
const pickedId = f.decision?.nomination_id || null;
const pickedDate = f.decision?.date || null;
const decided = !!(pickedId || pickedDate);
const top = v.leaderboard[0]?.votes || 0;
const leaderIds = pickedId ? [pickedId] : top > 0 ? v.leaderboard.filter((r) => r.votes === top).map((r) => r.id) : [];
const bestDate = !pickedDate && v.best_dates[0]?.available ? v.best_dates[0].date : null;
return { pickedId, pickedDate, decided, top, leaderIds, bestDate };
}
function answerHtml(st) {
const f = doc.fields, v = doc.view, n = doc.participants.length;
const title = (id) => "<em>" + esc(f.nominations.find((x) => x.id === id)?.movie.title || "a movie") + "</em>";
if (st.decided) {
const what = st.pickedId ? title(st.pickedId) : "a movie still to pick";
const when = st.pickedDate ? esc(dowLong(st.pickedDate) + ", " + md(st.pickedDate)) : "a night still to pick";
return "It's set: " + what + " on " + when + ".";
}
const parts = [];
if (st.leaderIds.length > 1)
parts.push(listJoin(st.leaderIds.slice(0, 3).map(title)) + " are tied at " + plural(st.top, "vote", "votes"));
else if (st.leaderIds.length === 1)
parts.push(title(st.leaderIds[0]) + " leads with " + plural(st.top, "vote", "votes"));
const bd = v.best_dates[0];
if (bd && bd.available > 0) {
parts.push(bd.everyone && n > 1
? "everyone can make " + esc(dowLong(bd.date) + ", " + md(bd.date))
: esc(dowLong(bd.date) + ", " + md(bd.date)) + " works for " + bd.available + "\u00a0of\u00a0" + n);
}
if (!parts.length)
return f.nominations.length || f.date_options.length
? "No one has voted or picked a night yet."
: "Nothing here yet. Add the nights you can make and suggest a few movies.";
const s = parts.join(", and ");
return (s.startsWith("<") ? s : s[0].toUpperCase() + s.slice(1)) + ".";
}
function waiting() {
const w = doc.view.waiting_on;
const groups = { "nights and votes": [], nights: [], votes: [] };
for (const p of new Set([...w.dates, ...w.votes])) {
const d = w.dates.includes(p), v = w.votes.includes(p);
groups[d && v ? "nights and votes" : d ? "nights" : "votes"].push(p);
}
const bits = Object.entries(groups).filter(([, ps]) => ps.length).map(([k, ps]) => listJoin(ps) + " for " + k);
return bits.length ? "Waiting on " + bits.join("; ") + "." : "";
}
function render() {
const f = doc.fields, v = doc.view, me = doc.you?.participant_id;
const n = doc.participants.length;
const st = standings();
const name = (pid) => doc.participants.find((p) => p.id === pid)?.name || "someone";
const ini = initials();
const focusId = document.activeElement?.id;
const searchVal = document.getElementById("q")?.value || "";
const nom = (id) => f.nominations.find((x) => x.id === id);
const metaOf = (m) => [m.year, m.runtime ? m.runtime + " min" : null, (m.genres || []).slice(0, 2).join(", ").toLowerCase() || null].filter(Boolean).join(", ");
const leaders = st.leaderIds.map(nom).filter(Boolean);
const suggestions = v.leaderboard.map((r) => nom(r.id)).filter((x) => x && !st.leaderIds.includes(x.id));
const w = st.decided ? "" : waiting();
const leaderCard = (x) => {
const m = x.movie, voted = me && x.votes.includes(me), picked = x.id === st.pickedId;
return `<article class="tile leader" aria-label="${esc(m.title || "Movie")}">
<div class="poster ${x.status === "loading" ? "loading" : ""}" ${m.poster_url ? `style="background-image:url('${esc(m.poster_url)}')"` : ""} role="img" aria-label="${esc((m.title || "Movie") + " poster")}"></div>
<div class="lhead">
<h3 class="t">${esc(m.title || "Loading…")}</h3>
<p class="meta">${esc(metaOf(m))}</p>
<div class="votes">${markers(x.votes, "voted for it")}<span class="badge">${x.votes.length}&nbsp;of&nbsp;${n}&nbsp;votes</span></div>
</div>
${m.overview ? `<p class="ov">${esc(m.overview)}</p>` : ""}
<div class="actions">
${me ? `<button class="pill small ${voted ? "on" : ""}" data-vote="${x.id}" aria-pressed="${!!voted}">${voted ? "✓ Voted" : "Vote"}</button>` : ""}
${m.trailer_url ? `<a class="pill small" href="${esc(m.trailer_url)}" target="_blank" rel="noopener">Watch trailer</a>` : ""}
${me ? `<button class="pill small ${picked ? "" : "primary"}" data-pickmovie="${x.id}">${picked ? "Unpick" : "Pick for the night"}</button>` : ""}
${me && x.by === me ? `<button class="link" data-withdraw="${x.id}">Remove</button>` : ""}
</div>
</article>`;
};
const suggestionTile = (x) => {
const m = x.movie, voted = me && x.votes.includes(me), isOpen = open.has(x.id);
return `<article class="tile sugg">
<span class="poster ${x.status === "loading" ? "loading" : ""}" ${m.poster_url ? `style="background-image:url('${esc(m.poster_url)}')"` : ""}></span>
<button class="open" data-open="${x.id}" aria-expanded="${isOpen}">
<span class="t">${esc(m.title || "Loading…")}</span>
<span class="meta">${esc(metaOf(m))}${x.status === "error" ? " (details unavailable)" : ""}</span>
</button>
<span class="badge n" title="${esc(plural(x.votes.length, "vote", "votes"))}">${x.votes.length}</span>
<div class="foot">
${markers(x.votes, "voted for it")}
${me ? `<button class="pill small ${voted ? "on" : ""}" data-vote="${x.id}" aria-pressed="${!!voted}">${voted ? "✓ Voted" : "Vote"}</button>` : ""}
</div>
${isOpen ? `<div class="detail">
${m.overview ? `<p>${esc(m.overview)}</p>` : ""}
<p class="muted" style="font-size:13px">Suggested by ${esc(name(x.by))}</p>
<div class="actions">
${m.trailer_url ? `<a class="pill small" href="${esc(m.trailer_url)}" target="_blank" rel="noopener">Watch trailer</a>` : ""}
${me ? `<button class="link" data-pickmovie="${x.id}">Pick for the night</button>` : ""}
${me && x.by === me ? `<button class="link" data-withdraw="${x.id}">Remove</button>` : ""}
</div>
</div>` : ""}
</article>`;
};
app.innerHTML = `
<header class="top wrap">
<div class="bar">
<a class="wordmark" href="/">asbard</a>
<div class="right">
<span class="live ${live ? "on" : ""}" id="live">${live ? "Live" : "Connecting"}</span>
<button class="pill small" id="share" aria-expanded="${drawer}">Invite friends</button>
</div>
</div>
<p class="doc-title">${esc(doc.title)}</p>
<p class="answer">${answerHtml(st)}</p>
${w ? `<p class="waiting">${esc(w)}</p>` : ""}
<div class="legend" aria-label="People">
${doc.participants.map((p) => `<span class="p"><span class="pm on" style="--c:${colorOf(p.id)}" aria-hidden="true">${esc(ini[p.id])}</span>${esc(p.name)}${p.id === me ? " (you)" : ""}</span>`).join("") || '<span class="muted">No one has joined yet.</span>'}
</div>
</header>
<div class="drawer wrap">
${me ? "" : `<form class="join" id="join"><span>Join to add your nights and votes.</span><input name="name" placeholder="Your name" required maxlength="60" autocomplete="given-name" aria-label="Your name"><button class="pill primary">Join</button></form>`}
${drawer ? `<div class="panel">
<label>Link for friends. Each person joins with their name.<input readonly value="${esc(boot.shareUrl)}" data-copy></label>
${me ? `<label>Your personal link. Paste it into Claude or ChatGPT to make changes by chatting.<input readonly value="${esc(boot.shareUrl + "?p=" + token)}" data-copy></label>
<p class="muted" style="margin:0;font-size:13px">Connect your AI once by adding <code>${esc(boot.origin)}/mcp</code> as a custom connector.</p>` : ""}
</div>` : ""}
</div>
<nav class="tabs wrap" aria-label="Sections">
<a class="pill small" href="#when">When</a>
<a class="pill small" href="#what">What</a>
<a class="pill small" href="#notes">Notes</a>
<a class="pill small" href="#activity">Activity</a>
</nav>
<div class="board wrap">
<section class="folder when" id="when" aria-labelledby="h-when">
<div class="tab"><h2 id="h-when">When</h2><span class="count">${f.date_options.length}</span></div>
<div class="tiles">
${f.date_options.map((o) => {
const mine = me && o.available.includes(me);
const cls = o.date === st.pickedDate ? "picked" : o.date === st.bestDate ? "best" : "";
return `<article class="tile night ${cls}">
<div class="head">
<span class="when-day"><span class="stamp">${esc(dowLong(o.date))}</span>${esc(md(o.date))}</span>
<span class="badge">${o.available.length}&nbsp;of&nbsp;${n}</span>
</div>
${markers(o.available, "can come")}
${me || cls ? `<div class="foot">
${me ? `<button class="pill small ${mine ? "on" : ""}" data-avail="${o.date}" aria-pressed="${!!mine}">${mine ? "✓ I'm in" : "I can come"}</button>` : "<span></span>"}
${o.date === st.pickedDate ? '<span class="badge red">The night</span>' : o.date === st.bestDate ? '<span class="badge lime">Best so far</span>' : ""}
${me ? `<button class="link" data-pickdate="${o.date}">${o.date === st.pickedDate ? "Unpick" : "Pick this night"}</button>` : ""}
</div>` : ""}
</article>`;
}).join("") || '<p class="empty">No nights yet. Add the ones you can make.</p>'}
</div>
${me ? `<div class="add">${adding.date
? `<form id="adddate"><input type="date" name="date" required aria-label="Date"><button class="pill small primary">Add night</button><button type="button" class="link" data-cancel="date">Cancel</button></form>`
: `<button class="pill small" data-adding="date">+ Add a night</button>`}</div>` : ""}
</section>
<section class="folder what" id="what" aria-labelledby="h-what">
<div class="tab"><h2 id="h-what">What</h2><span class="count">${f.nominations.length}</span></div>
${leaders.length ? `<p class="section-label">${st.pickedId ? "The pick" : leaders.length > 1 ? "Tied for the lead" : "Current leader"}</p>
<div class="leaders">${leaders.map(leaderCard).join("")}</div>` : ""}
<p class="section-label">${leaders.length ? "Suggested" : "Suggested movies"}</p>
${me ? `<div class="add" style="margin:0 0 12px">${adding.movie
? `<div class="search"><input id="q" placeholder="Search for a movie to suggest" autocomplete="off" value="${esc(searchVal)}" aria-label="Search for a movie"><div class="results" id="results" hidden></div></div>`
: `<button class="pill small" data-adding="movie">+ Suggest a movie</button>`}</div>` : ""}
<div class="tiles">
${suggestions.map(suggestionTile).join("") || `<p class="empty">${f.nominations.length ? "Nothing else suggested yet." : "No movies yet. Suggest one, or tell your AI your top five."}</p>`}
</div>
</section>
<div class="stack">
<section class="folder notes" id="notes" aria-labelledby="h-notes">
<div class="tab"><h2 id="h-notes">Notes</h2><span class="count">${f.notes.length}</span></div>
<div class="tiles">
${f.notes.map((nt) => `<article class="tile note"><p>${esc(nt.text)}</p><span class="by">${esc(name(nt.by))}</span></article>`).join("") || '<p class="empty">Snacks, whose place, start time.</p>'}
</div>
${me ? `<div class="add">${adding.note
? `<form id="addnote"><input name="text" placeholder="Bring popcorn" maxlength="1000" required aria-label="Note"><button class="pill small primary">Add note</button><button type="button" class="link" data-cancel="note">Cancel</button></form>`
: `<button class="pill small" data-adding="note">+ Add a note</button>`}</div>` : ""}
</section>
<section class="folder activity" id="activity" aria-labelledby="h-activity">
<div class="tab"><h2 id="h-activity">Activity</h2></div>
<ul class="feed">
${doc.activity.filter((a) => a.via !== "system").slice(0, 12).map((a) => `<li><span><span class="who">${esc(a.name)}</span>${a.via === "agent" ? ` <span class="badge">via ${esc(a.agent || "AI")}</span>` : ""} ${esc(a.summary)}</span><time class="stamp" datetime="${esc(a.at)}">${esc(ago(a.at))}</time></li>`).join("")}
</ul>
</section>
</div>
</div>`;
if (focusId) {
const el = document.getElementById(focusId);
if (el) {
el.focus();
if (el.setSelectionRange && el.value)
el.setSelectionRange(el.value.length, el.value.length);
}
}
wire();
}
function renderLive() {
const el = document.getElementById("live");
if (!el)
return;
el.className = "live" + (live ? " on" : "");
el.textContent = live ? "Live" : "Connecting";
}
function wire() {
const f = doc.fields, me = doc.you?.participant_id;
const on = (sel, fn) => app.querySelectorAll(sel).forEach((el) => el.addEventListener("click", () => fn(el)));
const submit = (id, fn) => document.getElementById(id)?.addEventListener("submit", (e) => { e.preventDefault(); fn(new FormData(e.target)); });
document.getElementById("share")?.addEventListener("click", () => { drawer = !drawer; render(); });
app.querySelectorAll("[data-copy]").forEach((el) => el.addEventListener("focus", () => {
el.select();
navigator.clipboard?.writeText(el.value).then(() => toast("Link copied"), () => { });
}));
submit("join", (fd) => send([{ op: "join", params: { name: fd.get("name") } }]));
submit("adddate", async (fd) => { if (await send([{ op: "add_date_options", params: { dates: [fd.get("date")] } }])) {
adding.date = false;
render();
} });
submit("addnote", async (fd) => { if (await send([{ op: "add_note", params: { text: fd.get("text") } }])) {
adding.note = false;
render();
} });
on("[data-adding]", (b) => { adding[b.dataset.adding] = true; render(); document.querySelector(b.dataset.adding === "movie" ? "#q" : `#add${b.dataset.adding} input`)?.focus(); });
on("[data-cancel]", (b) => { adding[b.dataset.cancel] = false; render(); });
on("[data-open]", (b) => { const id = b.dataset.open; open.has(id) ? open.delete(id) : open.add(id); render(); });
on("[data-avail]", (b) => {
const date = b.dataset.avail;
const mine = f.date_options.filter((o) => o.available.includes(me)).map((o) => o.date);
const next = mine.includes(date) ? mine.filter((d) => d !== date) : [...mine, date];
send([next.length
? { op: "set_availability", params: { available_dates: next, replace: true } }
: { op: "set_availability", params: { unavailable_dates: [date], replace: false } }]);
});
on("[data-vote]", (b) => {
const x = f.nominations.find((y) => y.id === b.dataset.vote);
send([{ op: x.votes.includes(me) ? "unvote" : "vote", params: { nomination_ids: [x.id] } }]);
});
on("[data-withdraw]", (b) => { if (confirm("Remove this movie from the board?"))
send([{ op: "withdraw_nomination", params: { nomination_id: b.dataset.withdraw } }]); });
on("[data-pickmovie]", (b) => {
const id = b.dataset.pickmovie, d = f.decision;
send(d?.nomination_id === id
? [{ op: "decide", params: { clear: true } }, ...(d.date ? [{ op: "decide", params: { date: d.date } }] : [])]
: [{ op: "decide", params: { nomination_id: id } }]);
});
on("[data-pickdate]", (b) => {
const date = b.dataset.pickdate, d = f.decision;
send(d?.date === date
? [{ op: "decide", params: { clear: true } }, ...(d.nomination_id ? [{ op: "decide", params: { nomination_id: d.nomination_id } }] : [])]
: [{ op: "decide", params: { date } }]);
});
const q = document.getElementById("q"), box = document.getElementById("results");
if (!q)
return;
let timer;
q.addEventListener("keydown", (e) => { if (e.key === "Escape") {
adding.movie = false;
render();
} });
q.addEventListener("input", () => {
clearTimeout(timer);
if (!q.value.trim()) {
box.hidden = true;
return;
}
timer = setTimeout(async () => {
const res = await fetch("/api/d" + path + "/search?provider=movies&q=" + encodeURIComponent(q.value));
const data = await res.json();
if (!res.ok) {
toast(data.error);
return;
}
box.innerHTML = data.results.map((r) => `<button class="result" data-id="${r.id}"><img src="${esc(r.poster_thumb || "")}" alt=""><span><strong>${esc(r.title)}</strong> <span class="meta">${r.year || ""}</span><br><span class="meta">${esc(r.overview)}</span></span></button>`).join("")
|| '<p class="empty" style="padding:8px">No matches. Try another spelling.</p>';
box.hidden = false;
box.querySelectorAll("[data-id]").forEach((b) => b.addEventListener("click", async () => {
adding.movie = false;
await send([{ op: "nominate", params: { movies: [{ tmdb_id: Number(b.dataset.id) }] } }]);
}));
}, 250);
});
}
render();
connect();
setInterval(() => { if (!["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName))
render(); }, 60000);
}
const TMDB_NOTICE = "This product uses the TMDB API but is not endorsed or certified by TMDB.";
function shell({ title, head = "", body }) {
return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400;1,9..144,400&family=Hanken+Grotesk:wght@400;600&family=JetBrains+Mono:wght@500&display=swap">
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
title: "asbard: plan things together, with your AI",
head: `<meta name="description" content="Shared planning boards that you, your friends and your AI agents edit together.">`,
body: `<main class="landing">
<a class="wordmark" href="/">asbard</a>
<h1>Plan movie night <em>together</em>.</h1>
<p class="lede">Make a board, send the link to friends, and tell Claude or ChatGPT “I can do Wednesday or Thursday, and my top five are Heat, Inception, The Matrix, Arrival and Spirited Away.” Your nights and picks show up for everyone, posters and trailers included.</p>
<form id="create" class="create">
<span class="tab">New board</span>
<label>Planning
<select name="type">${options}</select>
</label>
<label>Title
<input name="title" placeholder="Friday movie night" maxlength="120">
</label>
<label>Your name
<input name="name" placeholder="Dane" required maxlength="60" autocomplete="given-name">
</label>
<div><button type="submit" class="pill primary">Create board</button></div>
<p class="err" hidden></p>
</form>
<section class="how">
<h2>With an AI agent</h2>
<p>Add <code>${escapeHtml(origin)}/mcp</code> as a custom connector in Claude (or an MCP app in ChatGPT). Then paste your personal board link into the chat and say what you want.</p>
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
<meta name="description" content="${escapeHtml(doc.title)}, a shared ${escapeHtml(doc.type)} board on asbard. AI agents: edit via the MCP server at ${escapeHtml(origin)}/mcp">`,
body: `<main id="app">
<h1 class="doc-title">${escapeHtml(doc.title)}</h1>
<pre class="md">${escapeHtml(markdown)}</pre>
</main>
<footer class="foot-page wrap"><div>
<p>AI agents: read this board as text at <a href="${escapeHtml(shareUrl)}.md">${escapeHtml(shareUrl)}.md</a> and edit it through the MCP server at <code>${escapeHtml(origin)}/mcp</code>.</p>
<p>Movie data and images from <a href="https://www.themoviedb.org/" rel="noopener">TMDB</a>. ${TMDB_NOTICE}</p>
</div></footer>
<script>window.__ASBARD__ = ${boot};</script>
<script type="module" src="/app.js"></script>`,
});
}
const LLMS_TXT = `# asbard
> Shared planning boards (movie nights, more coming) that people and their AI agents edit together.
## For AI agents
- MCP server (Streamable HTTP, no sign-in): {origin}/mcp
- Tools: get_document(url), search(url, provider, query), apply_operations(url, operations), create_document(type, your_name)
- Any board link {origin}/<space>/<doc> can be read as markdown at {origin}/<space>/<doc>.md
- Links ending in ?p=<token> are personal: edits made with them are attributed to that person.
`;
const APP_CSS = `
:root{
--paper:#FCF7F4; --white:#FFFFFF; --ink:#151515; --muted:#6B6560; --stone:#ECE9E3; --hairline:#D9D4CC;
--red:#EE6B3A; --red-deep:#A13732; --teal:#56ABB9; --yellow:#E9C959; --green:#4AA25E; --mauve:#C7A1B6; --orange:#EA9D51;
--sky:#DBEDF0; --lime:#E5F0D5; --lilac:#E7D8E8; --blush:#EFCAC0; --apricot:#F8D6AE; --butter:#F6E9B7;
--serif:Fraunces,Georgia,serif; --sans:"Hanken Grotesk",ui-sans-serif,system-ui,sans-serif; --mono:"JetBrains Mono",ui-monospace,monospace;
--gutter:clamp(24px,5vw,64px); --ease:cubic-bezier(.3,1.3,.5,1);
--shadow-paper:0 1px 0 rgba(21,21,21,.08),2px 3px 0 rgba(21,21,21,.06);
--shadow-panel:0 12px 32px -12px rgba(21,21,21,.18);
--grain:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .05 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
color-scheme:light;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-padding-top:72px}
body{margin:0;background:var(--paper) var(--grain);color:var(--ink);font:16px/1.55 var(--sans)}
a{color:inherit;text-underline-offset:3px;text-decoration-thickness:1px}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
button,input,select{font:inherit;color:inherit}
button{cursor:pointer}
code,.mono{font-family:var(--mono);font-size:13px;font-weight:500}
code{background:var(--butter);border-radius:999px;padding:1px 8px;overflow-wrap:anywhere}
.muted{color:var(--muted)}
.wrap{max-width:1240px;margin:0 auto;padding-left:var(--gutter);padding-right:var(--gutter)}
/* type */
.wordmark{font-family:var(--serif);font-size:24px;letter-spacing:-.5px;text-decoration:none}
.answer{font-family:var(--serif);font-weight:400;font-size:clamp(30px,5.2vw,56px);line-height:1.04;letter-spacing:-1px;margin:0 0 14px;max-width:18em;text-wrap:balance}
.answer em{font-style:italic}
.stamp{font-family:var(--sans);font-size:11px;font-weight:600;letter-spacing:1.2px;text-transform:uppercase}
.badge{display:inline-block;font-family:var(--mono);font-size:12px;font-weight:500;background:var(--butter);border-radius:999px;padding:2px 10px;white-space:nowrap}
.badge.red{background:var(--red)}
.badge.lime{background:var(--lime);box-shadow:inset 0 0 0 1px rgba(21,21,21,.15)}
/* buttons: pills with a fineliner outline */
.pill{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--ink);border-radius:999px;background:var(--white);padding:8px 16px;font-size:15px;font-weight:600;line-height:1.2;text-decoration:none;white-space:nowrap;transition:transform 160ms var(--ease)}
.pill.small{padding:5px 12px;font-size:13px}
.pill.primary{background:var(--red)}
.pill.on{background:var(--lime)}
.pill:active{transform:translateY(1px)}
.link{background:none;border:0;padding:0;font-size:14px;color:var(--muted);text-decoration:underline;text-underline-offset:3px}
.link:hover{color:var(--ink)}
input,select{background:var(--white);border:1px solid var(--hairline);border-radius:14px;padding:10px 14px;min-width:0;font-size:16px}
input:focus,select:focus{outline:2px solid var(--ink);outline-offset:0;border-color:transparent}
/* header */
.top{padding-top:28px;padding-bottom:8px}
.bar{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:28px}
.bar .right{display:flex;gap:14px;align-items:center}
.live{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--muted)}
.live::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--hairline)}
.live.on::before{background:var(--green)}
.doc-title{font-size:18px;font-weight:600;margin:0 0 8px}
.waiting{color:var(--muted);margin:0 0 18px;max-width:40em}
.legend{display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;font-size:15px}
.legend .p{display:inline-flex;align-items:center;gap:8px}
.drawer .panel{background:var(--white);border-radius:24px;box-shadow:var(--shadow-panel);padding:20px;margin:20px 0 4px;display:grid;gap:14px;max-width:640px}
.drawer label{display:grid;gap:6px;font-size:13px;color:var(--muted)}
.drawer input{width:100%}
.join{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:20px 0 4px;background:var(--white);border-radius:24px;box-shadow:var(--shadow-panel);padding:14px 16px;max-width:640px}
/* person markers: one crayon color per person */
.pm{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;font-size:11px;font-weight:600;line-height:1;flex:none;
border:1px dashed #B9B3AA;color:#9C958D;background:transparent}
.pm.on{border:1px solid var(--ink);color:var(--ink);background:var(--c)}
.pms{display:flex;gap:4px;flex-wrap:wrap}
/* board of folders */
.tabs{display:none}
.board{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.85fr) minmax(0,1fr);gap:56px 32px;align-items:start;padding-top:56px;padding-bottom:72px}
.stack{display:grid;gap:56px;min-width:0}
.folder{position:relative;border:1px solid var(--ink);background:var(--f) var(--grain);padding:16px;min-width:0;scroll-margin-top:80px}
.folder>.tab{position:absolute;left:-1px;bottom:100%;display:flex;align-items:center;gap:10px;height:32px;padding:0 16px;
background:var(--f) var(--grain);border:1px solid var(--ink);border-bottom:0;border-radius:10px 10px 0 0;margin:0}
.folder>.tab::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--f)}
.folder>.tab h2{font-size:15px;font-weight:600;margin:0}
.folder>.tab .count{font-family:var(--mono);font-size:12px;color:var(--muted)}
.folder.when{--f:var(--sky)} .folder.what{--f:var(--butter)} .folder.notes{--f:var(--lilac)} .folder.activity{--f:var(--stone)}
.tiles{display:grid;gap:12px}
.tile{background:var(--white);border:1px solid var(--hairline);border-radius:14px;box-shadow:var(--shadow-paper);padding:14px 16px;min-width:0}
.empty{margin:4px 2px;color:var(--muted)}
.add{margin-top:14px}
.add form{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.add form input{flex:1 1 160px}
.section-label{font-size:13px;font-weight:600;color:var(--muted);margin:0 2px 10px}
.section-label+.tiles{margin-bottom:0}
/* nights */
.night .head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px}
.night .when-day{font-size:18px;font-weight:600;line-height:1.25}
.night .when-day .stamp{display:block;color:var(--muted);margin-bottom:2px}
.night .foot{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:12px}
.night.best{background:var(--lime)}
.night.picked{background:var(--apricot);border-color:var(--ink)}
/* the leader */
.leader{display:grid;grid-template-columns:minmax(96px,150px) 1fr;grid-template-rows:auto auto 1fr;column-gap:18px;padding:16px;border-color:var(--ink)}
.leader .poster{grid-row:1/4;width:100%;aspect-ratio:2/3;border-radius:6px;background:var(--stone) center/cover no-repeat;border:1px solid var(--ink)}
.leader .lhead,.leader .ov,.leader .actions{grid-column:2}
.leader .t{font-family:var(--serif);font-size:clamp(26px,3vw,34px);line-height:1.05;letter-spacing:-.5px;margin:6px 0 6px;font-weight:400}
.leader .meta{font-family:var(--mono);font-size:12px;color:var(--muted);margin:0 0 10px}
.leader .ov{margin:0 0 12px;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.leader .votes{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.leader .actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;align-self:start}
.leaders{display:grid;gap:12px;margin-bottom:28px}
/* suggestions */
.sugg{display:grid;grid-template-columns:44px minmax(0,1fr) auto;gap:4px 12px;align-items:start}
.sugg .poster{width:44px;aspect-ratio:2/3;border-radius:4px;background:var(--stone) center/cover no-repeat;grid-row:span 2}
.sugg .open{all:unset;cursor:pointer;min-width:0;display:block}
.sugg .open:focus-visible{outline:2px solid var(--ink);outline-offset:2px;border-radius:4px}
.sugg .t{font-size:16px;font-weight:600;line-height:1.25;display:block}
.sugg .meta{font-family:var(--mono);font-size:12px;color:var(--muted);display:block;margin-top:2px}
.sugg .n{grid-column:3;grid-row:1}
.sugg .foot{grid-column:2/4;display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:8px}
.sugg .detail{grid-column:1/4;margin-top:12px;padding-top:12px;border-top:1px dashed var(--hairline);display:grid;gap:10px}
.sugg .detail p{margin:0}
.sugg .actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.loading{background-image:linear-gradient(90deg,var(--stone),#F5F2EE,var(--stone))!important;background-size:200% 100%!important;animation:shimmer 1.4s linear infinite}
@keyframes shimmer{to{background-position:-200% 0}}
.search{position:relative}
.search input{width:100%;border-radius:999px;border-color:var(--ink)}
.results{position:absolute;z-index:5;left:0;right:0;top:calc(100% + 8px);background:var(--white);border-radius:24px;box-shadow:var(--shadow-panel);padding:8px;max-height:60vh;overflow:auto}
.result{display:grid;grid-template-columns:34px 1fr;gap:12px;align-items:center;width:100%;text-align:left;background:none;border:0;border-radius:14px;padding:8px}
.result:hover,.result:focus-visible{background:var(--sky)}
.result img{width:34px;aspect-ratio:2/3;object-fit:cover;border-radius:4px;background:var(--stone)}
.result .meta{color:var(--muted);font-size:13px}
/* notes + activity */
.note p{margin:0 0 6px}
.note .by{font-size:13px;color:var(--muted)}
.feed{list-style:none;margin:0;padding:0;display:grid;gap:12px;font-size:14px}
.feed li{display:grid;gap:2px}
.feed .who{font-weight:600}
.feed .stamp{color:var(--muted)}
/* no-JS view + footer */
#app>.doc-title,#app>.md{max-width:46rem;margin-left:auto;margin-right:auto;padding-left:var(--gutter);padding-right:var(--gutter)}
#app>.doc-title{padding-top:32px}
.md{white-space:pre-wrap;font:15px/1.6 var(--sans);color:var(--muted)}
.foot-page{padding-bottom:40px;color:var(--muted);font-size:13px}
.foot-page>div{border-top:1px solid var(--hairline);padding-top:24px}
.foot-page p{margin:4px 0;max-width:60em}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--ink);color:var(--white);padding:10px 18px;border-radius:999px;max-width:calc(100vw - 48px);z-index:10;font-size:14px}
/* landing */
.landing{max-width:720px;margin:0 auto;padding:40px var(--gutter) 80px}
.landing h1{font-family:var(--serif);font-weight:400;font-size:clamp(40px,7vw,72px);line-height:1;letter-spacing:-1.5px;margin:40px 0 20px}
.landing .lede{font-size:18px;color:var(--muted);margin:0 0 36px;max-width:34em}
.create{border:1px solid var(--ink);background:var(--sky) var(--grain);padding:20px;display:grid;gap:14px;max-width:420px;margin:32px 0 48px;position:relative}
.create .tab{position:absolute;left:-1px;bottom:100%;height:32px;display:flex;align-items:center;padding:0 16px;background:var(--sky) var(--grain);border:1px solid var(--ink);border-bottom:0;border-radius:10px 10px 0 0;font-weight:600;font-size:15px}
.create .tab::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--sky)}
.create label{display:grid;gap:6px;font-size:13px;font-weight:600}
.create .err{color:var(--red-deep);margin:0}
.how h2{font-size:20px;font-weight:600;margin:0 0 6px}
.how p{margin:0;color:var(--muted)}
@media (hover:hover) and (prefers-reduced-motion:no-preference){
.tile{transition:transform 300ms var(--ease)}
.sugg:hover,.night:hover{transform:rotate(-.6deg)}
}
@media (max-width:1100px){
.board{grid-template-columns:minmax(0,1fr) minmax(0,1.6fr)}
.stack{grid-column:1/-1;grid-template-columns:1fr 1fr;gap:32px}
}
@media (max-width:760px){
.tabs{display:flex;gap:8px;position:sticky;top:0;z-index:6;background:var(--paper);padding-top:10px;padding-bottom:10px;overflow-x:auto;border-bottom:1px solid var(--hairline)}
.tabs a{flex:none}
.board{display:grid;grid-template-columns:1fr;gap:64px;padding-top:56px}
.stack{grid-column:auto;grid-template-columns:1fr;gap:64px}
.leader{grid-template-columns:88px 1fr;grid-template-rows:auto;column-gap:14px}
.leader .poster{grid-row:1}
.leader .ov,.leader .actions{grid-column:1/-1}
.leader .ov{margin-top:14px}
.leader .t{font-size:26px}
.bar{margin-bottom:20px}
}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
`;
const APP_JS = `(${clientMain.toString()})();\n`;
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
