// MovieBunch Worker: routes for the web UI, JSON API, live updates, markdown for agents, and /mcp.

import { DocObject } from "./doc-object.js";
import { handleMcp, parseDocUrl } from "./mcp.js";
import { listOperations, listProviders } from "./engine.js";
import { getType, TYPES } from "./types/index.js";
import { UserError, json, randomId, todayIn } from "./util.js";
import { landingPage, docPage, startPage, APP_JS, APP_CSS, LLMS_TXT } from "./ui.js";
import { PRESETS } from "./process.js";

export { DocObject };

const DOC_PATH = /^\/([A-Za-z0-9]{3,32})\/([A-Za-z0-9]{3,32})(\.md)?\/?$/;
const WS_PATH = /^\/([A-Za-z0-9]{2,32})\/([A-Za-z0-9]{3,32})\/ws$/; // also /gp/<id>/ws
// Movie parties (guided picks):
//   /start                  choose a process        /start/swipe, /start/egger, /start/slips   start one
//   /g, /g/<process>        same pages (redirect to /start…)
//   /g/<space>/<doc>        the party link          /g/<space>/<doc>/<step>   each wizard step
const PICK_PATH = /^\/g\/([A-Za-z0-9]{3,32})\/([A-Za-z0-9]{3,32})(?:\/([a-z-]{2,20}))?\/?$/; // older party links; still served
// Guided paths: a party is a board stored under "gp/<id>".
//   /gp/<id>            the party link (phone wizard; the step comes from the board's state)
//   /gp/<id>/<step>     each wizard step        /gp/<id>/board   the full board        /gp/<id>.md   text view
const PARTY_PATH = /^\/gp\/([A-Za-z0-9]{4,32})(?:\/([a-z-]{2,20}))?(\.md)?\/?$/;
const START_PATH = /^\/(start|g|gp)(?:\/([a-z]{2,20}))?\/?$/;
const API_DOC = /^\/api\/d\/([A-Za-z0-9]{2,32})\/([A-Za-z0-9]{3,32})(\/ops|\/search)?$/;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // One address for everyone: www.moviebunch.com → moviebunch.com (personal links are stored per address).
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    const path = url.pathname;
    try {
      if (path === "/mcp") return handleMcp(request, makeApi(env));
      if (path === "/" && request.method === "GET") return html(landingPage(Object.values(TYPES), url.origin));
      if (path === "/app.js") return asset(APP_JS, "text/javascript; charset=utf-8");
      if (path === "/app.css") return asset(APP_CSS, "text/css; charset=utf-8");
      if (path === "/llms.txt") return asset(LLMS_TXT.replaceAll("{origin}", url.origin), "text/plain; charset=utf-8");
      if (path === "/favicon.ico") return new Response(null, { status: 204 });

      let s = path.match(START_PATH);
      if (s && request.method === "GET" && !(s[1] === "gp" && s[2])) {
        if (s[2] && !PRESETS[s[2]]) return html(notFoundPage(), 404);
        if (s[1] !== "start") return Response.redirect(`${url.origin}/start${s[2] ? `/${s[2]}` : ""}`, 302);
        // For now every party is a Swipe match: /start opens it directly. (/start/egger and /start/slips still work, unlisted.)
        return html(startPage(PRESETS, s[2] || "swipe", url.origin));
      }

      if (path === "/api/docs" && request.method === "POST") {
        const body = await request.json();
        const api = makeApi(env);
        const out = await api.create({
          type: body.type,
          title: body.title,
          creatorName: body.name,
          timezone: body.timezone,
          party: !!body.guided?.preset,
        });
        const share = out.ref.space === "gp" ? `${url.origin}/gp/${out.ref.doc}/board` : `${url.origin}/${out.ref.space}/${out.ref.doc}`;
        const result = { share_url: share, personal_url: `${share}?p=${out.creatorToken}` };
        // A movie party: open a guided pick's lobby right away and send the host to the phone wizard.
        if (body.guided?.preset) {
          const params = { preset: body.guided.preset, lobby: true };
          const per = Number(body.guided.per_person);
          if (body.guided.preset === "swipe" && per >= 1 && per <= 10 && per !== 5) {
            params.stages = PRESETS.swipe.stages.map((st) => (st.type === "nominate" ? { ...st, per_person: per } : st));
            params.rules = PRESETS.swipe.rules.replace("up to 5 movies", `up to ${per} movie${per === 1 ? "" : "s"}`);
          }
          // A party is tonight: record today's date in the board's timezone as the night.
          const tz = (await api.read({ ...out.ref, token: out.creatorToken })).timezone;
          const tonight = todayIn(tz).date;
          const started = await api.apply(out.ref, {
            ops: [
              { op: "add_date_options", params: { dates: [tonight] } },
              { op: "decide", params: { date: tonight } },
              { op: "start_guided_pick", params },
            ],
            token: out.creatorToken,
            via: "web",
          });
          if (started.error) return json({ error: started.error }, started.status || 400);
          const party = `${url.origin}/gp/${out.ref.doc}`;
          result.party_url = party;
          result.host_url = `${party}?p=${out.creatorToken}`;
        }
        return json(result);
      }

      let m = path.match(API_DOC);
      if (m) {
        const ref = { space: m[1], doc: m[2], key: `${m[1]}/${m[2]}` };
        const api = makeApi(env);
        if (!m[3] && request.method === "GET") return json(await api.read({ ...ref, token: url.searchParams.get("p") }));
        if (m[3] === "/ops" && request.method === "POST") {
          const body = await request.json();
          const out = await api.apply(ref, { ops: body.ops, token: body.p || null, via: "web" });
          if (out.error) return json({ error: out.error }, out.status || 400);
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
      if (m) return docStub(env, `${m[1]}/${m[2]}`).fetch(request);

      m = path.match(PARTY_PATH);
      if (m && request.method === "GET") {
        const ref = { space: "gp", doc: m[1], key: `gp/${m[1]}` };
        const stub = docStub(env, ref.key);
        if (!(await stub.exists())) return html(notFoundPage(), 404);
        const party = `${url.origin}/gp/${ref.doc}`;
        const token = url.searchParams.get("p");
        const md = await stub.markdown(party, token);
        if (m[3]) return new Response(md, { headers: { "content-type": "text/markdown; charset=utf-8" } });
        const doc = await stub.read(token);
        return html(docPage({ doc, markdown: md, shareUrl: `${party}/board`, origin: url.origin, mode: m[2] === "board" ? "board" : "wizard" }));
      }

      m = path.match(PICK_PATH);
      if (m && request.method === "GET") {
        const ref = { space: m[1], doc: m[2], key: `${m[1]}/${m[2]}` };
        const stub = docStub(env, ref.key);
        if (!(await stub.exists())) return html(notFoundPage(), 404);
        const share = `${url.origin}/${ref.space}/${ref.doc}`;
        const doc = await stub.read(url.searchParams.get("p"));
        const md = await stub.markdown(share, url.searchParams.get("p"));
        return html(docPage({ doc, markdown: md, shareUrl: share, origin: url.origin, mode: "wizard" }));
      }


      m = path.match(DOC_PATH);
      if (m && request.method === "GET") {
        const ref = { space: m[1], doc: m[2], key: `${m[1]}/${m[2]}` };
        const stub = docStub(env, ref.key);
        if (!(await stub.exists())) return html(notFoundPage(), 404);
        const share = `${url.origin}/${ref.space}/${ref.doc}`;
        const md = await stub.markdown(share, url.searchParams.get("p"));
        const wantsMarkdown = m[3] || (request.headers.get("accept") || "").includes("text/markdown");
        if (wantsMarkdown) return new Response(md, { headers: { "content-type": "text/markdown; charset=utf-8" } });
        const doc = await stub.read(url.searchParams.get("p"));
        return html(docPage({ doc, markdown: md, shareUrl: share, origin: url.origin }));
      }

      return html(notFoundPage(), 404);
    } catch (err) {
      const status = err instanceof UserError ? err.status : /not found/i.test(err.message) ? 404 : 500;
      if (status === 500) console.error(err);
      return json({ error: err.message || "Something went wrong" }, status);
    }
  },
};

function docStub(env, key) {
  return env.DOCS.get(env.DOCS.idFromName(key));
}

// The same API backs the web UI routes and the MCP tools.
export function makeApi(env) {
  return {
    async read(ref) {
      const stub = docStub(env, ref.key);
      if (!(await stub.exists())) throw new UserError("Document not found. Check the link.", 404);
      return stub.read(ref.token || null);
    },
    async markdown(ref, url) {
      return docStub(env, ref.key).markdown(url, ref.token || null);
    },
    async apply(ref, { ops, token, via, agent }) {
      const stub = docStub(env, ref.key);
      if (!(await stub.exists())) return { error: "Document not found. Check the link.", status: 404 };
      return stub.apply({ ops, token, via, agent });
    },
    async search(ref, providerName, query, options = {}) {
      const stub = docStub(env, ref.key);
      if (!(await stub.exists())) throw new UserError("Document not found.", 404);
      const { type } = await stub.read(null);
      const provider = getType(type).providers?.[providerName];
      if (!provider) {
        throw new UserError(`No lookup named "${providerName}". Available: ${Object.keys(getType(type).providers || {}).join(", ") || "none"}.`);
      }
      if (!query.trim()) return [];
      return provider.search(query.trim(), env, options);
    },
    async create({ type, title, creatorName, timezone, party = false }) {
      if (!getType(type)) throw new UserError(`Unknown type "${type}". Types: ${Object.keys(TYPES).join(", ")}.`);
      if (!creatorName || !String(creatorName).trim()) throw new UserError("Your name is required.");
      // Parties get one short, unguessable id (/gp/<id>); regular boards get /<space>/<doc>.
      const ref = party ? { space: "gp", doc: randomId(6) } : { space: randomId(6), doc: randomId(10) };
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
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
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
  return `<!doctype html><meta charset="utf-8"><title>Not found · MovieBunch</title><link rel="stylesheet" href="/app.css"><main class="wrap"><h1>Not found</h1><p>That board doesn't exist. <a href="/">Start a new one</a>.</p></main>`;
}

export { parseDocUrl };
