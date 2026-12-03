// Type-agnostic document engine: create docs, resolve who is acting, validate → prepare → apply
// operations atomically, and apply enrichment results. Pure apart from provider calls in prepare,
// so it is unit-testable outside the Worker.

import { getType } from "./types/index.js";
import { UserError, randomId, todayIn, validate } from "./util.js";

const ACTIVITY_LIMIT = 100;

// Operations every document type has, handled by the engine itself.
export const ENGINE_OPS = {
  join: {
    description:
      "Add the acting person to this document by name. Only needed when the link has no ?p= personal token. Returns their personal link — tell the person to use that link from now on. Later operations in the same call act as this person.",
    params: { type: "object", required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 60 } } },
  },
};

export function createDoc({ type, title, timezone = "America/Chicago", creatorName, party = false, now = new Date().toISOString() }) {
  const def = getType(type);
  if (!def) throw new UserError(`Unknown document type "${type}".`);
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
  if (party) doc.party = true; // a movie party (guided path): the board is just the pot and the pick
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
    throw new UserError(
      `Someone named "${clean}" is already in this document. If that's this person, use their personal link (it ends in ?p=…). Otherwise join with a different name, like "${clean} B."`,
      409,
    );
  }
  const pid = `p${Object.keys(doc.participants).length + 1}_${randomId(4)}`;
  const token = randomId(16);
  doc.participants[pid] = { name: clean, joined_at: now };
  secrets.tokens[token] = pid;
  return { pid, token };
}

export function resolveActor(doc, secrets, token) {
  if (!token) return null;
  const pid = secrets.tokens[token];
  if (!pid || !doc.participants[pid]) return null;
  return { pid, name: doc.participants[pid].name };
}

export function listOperations(type) {
  const def = getType(type);
  const all = { ...ENGINE_OPS, ...def.operations };
  return Object.entries(all).map(([name, op]) => ({ name, description: op.description, params: op.params }));
}

export function listProviders(type) {
  const def = getType(type);
  return Object.entries(def.providers || {}).map(([name, p]) => ({ name, description: p.description }));
}

/**
 * Run a batch of operations atomically.
 * @param getState () => {doc, secrets} — read *after* the async prepare step, so a concurrent
 *                 edit that landed meanwhile is never overwritten.
 * @param ops   [{op, params}]
 * @param opts  {token, via: "agent"|"web", agent?: string, env, now?}
 * @returns {doc, secrets, results, enrich, joined?} — new objects; inputs are untouched.
 */
export async function runOperations(getState, ops, opts) {
  const def = getType(getState().doc.type);
  const now = opts.now || new Date().toISOString();
  if (!Array.isArray(ops) || ops.length === 0) throw new UserError("operations must be a non-empty array.");
  if (ops.length > 25) throw new UserError("At most 25 operations per call.");

  // 1) Validate everything before touching anything.
  const all = { ...ENGINE_OPS, ...def.operations };
  ops.forEach((o, i) => {
    const spec = all[o?.op];
    if (!spec) {
      throw new UserError(`Operation ${i + 1}: unknown op "${o?.op}". Allowed: ${Object.keys(all).join(", ")}.`);
    }
    const errors = validate(spec.params, o.params ?? {}, `operations[${i}].params`);
    if (errors.length) throw new UserError(`Operation ${i + 1} (${o.op}): ${errors.join("; ")}`);
  });

  // 2) Prepare (async: may call providers, e.g. resolve a movie title to an id).
  const prepared = [];
  for (const [i, o] of ops.entries()) {
    const spec = all[o.op];
    try {
      prepared.push(spec.prepare ? await spec.prepare(o.params ?? {}, { env: opts.env, now }) : o.params ?? {});
    } catch (err) {
      throw asUserError(err, `Operation ${i + 1} (${o.op})`);
    }
  }

  // 3) Apply to a copy of the *current* state; any failure leaves the stored doc unchanged.
  //    No awaits from here on, so nothing can interleave between this read and the caller's commit.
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
        if (actor) throw new UserError(`Already acting as ${actor.name}; no need to join.`);
        const { pid, token } = addParticipant(doc, secrets, params.name, now);
        actor = { pid, name: doc.participants[pid].name };
        joined = { pid, token, name: actor.name };
        const summary = "joined";
        log(doc, { ...actor, via: opts.via, agent: opts.agent }, summary, now);
        def.onJoin?.(doc, pid, { now }); // e.g. a guided pick's lobby adds them as a player
        results.push({ op: "join", summary });
        continue;
      }
      const ctx = { actor, env: opts.env, now, via: opts.via };
      const out = def.operations[o.op].apply(doc, params, ctx) || {};
      if (out.enrich) enrich.push(...out.enrich);
      log(doc, { ...(actor || { name: "Someone" }), via: opts.via, agent: opts.agent }, out.summary || o.op, now);
      results.push({ op: o.op, summary: out.summary || o.op });
    } catch (err) {
      throw asUserError(err, `Operation ${i + 1} (${o.op})`);
    }
  }

  doc.version = state.doc.version + 1;
  return { doc, secrets, results, enrich, joined, actor };
}

// Apply one enrichment result (a function from the type's enrich()). Returns true if the doc changed.
export function applyEnrichment(doc, applyFn, now = new Date().toISOString()) {
  if (!applyFn) return false;
  const summary = applyFn(doc);
  doc.version += 1;
  if (summary) log(doc, { name: "MovieBunch", via: "system" }, summary, now);
  return true;
}

export function viewOf(doc) {
  return getType(doc.type).view(doc);
}

// What browsers and agents receive (never includes tokens).
// A doc as one viewer may see it: the type strips anything secret from them (e.g. guided-pick ballots).
function shownTo(doc, actor) {
  const def = getType(doc.type);
  return def.redact ? def.redact(doc, actor?.pid ?? null) : doc;
}

export function publicDoc(fullDoc, { actor = null } = {}) {
  const doc = shownTo(fullDoc, actor);
  return {
    type: doc.type,
    party: !!doc.party,
    path: doc.path || (doc.party ? "swipe-match" : null),
    title: doc.title,
    timezone: doc.timezone,
    today: todayIn(doc.timezone),
    version: doc.version,
    you: actor ? { participant_id: actor.pid, name: actor.name } : null,
    participants: Object.entries(doc.participants).map(([id, p]) => ({ id, name: p.name })),
    fields: doc.fields,
    view: viewOf(doc),
    // System lines (older boards logged enrichment) aren't sent: they're noise for people and agents.
    activity: doc.activity.filter((a) => a.via !== "system").slice(-20).reverse(),
  };
}

export function markdownOf(fullDoc, { url, actor = null } = {}) {
  const doc = shownTo(fullDoc, actor);
  const def = getType(doc.type);
  const today = todayIn(doc.timezone);
  const people = Object.values(doc.participants).map((p) => p.name);
  const head = [
    `# ${doc.title}`,
    "",
    `_${def.label} on MovieBunch · today is ${today.weekday} ${today.date} (${doc.timezone}) · ${people.length ? `people: ${people.join(", ")}` : "no one has joined yet"}_`,
    "",
  ];
  const tail = [
    "",
    "---",
    `AI agents: this document is editable through the MovieBunch MCP server at ${url ? new URL(url).origin : "https://moviebunch.com"}/mcp${url ? ` — pass this URL to its tools: ${url}` : ""}.`,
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
  if (doc.activity.length > ACTIVITY_LIMIT) doc.activity.splice(0, doc.activity.length - ACTIVITY_LIMIT);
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
