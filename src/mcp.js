// Minimal MCP server (Streamable HTTP transport, stateless, JSON responses).
// Four tools that work for every document type: get_document, search, apply_operations, create_document.
// `api` is injected so this file is testable without Durable Objects.

import { TYPES } from "./types/index.js";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `MovieBunch hosts movie-night boards that friends and their AI agents edit together (pick a night, suggest movies, vote, guided picks).
When the user shares a MovieBunch link, pass the full link — including any ?p=… personal token — as \`url\`.
Workflow: get_document first (it lists the allowed operations, lookups, today's date and who "you" are) → search when you need an id (e.g. a movie) → apply_operations with all the edits for the user's message in one call.
Act only on what the user actually said; never invent votes or availability for other people. Resolve relative dates ("Wednesday") using the document's \`today\`. After editing, tell the user briefly what changed.`;

const URL_PROP = {
  type: "string",
  description: "The MovieBunch board link exactly as the user gave it, including any ?p=… personal token.",
};

export const TOOLS = [
  {
    name: "get_document",
    title: "Read a MovieBunch board",
    description:
      "Read a MovieBunch board from its link. Returns the current content, computed summary (e.g. leading movie, best date), who you are acting as, today's date in the document's timezone, the version, recent activity, and the exact operations and lookups this document type allows. Call this before editing.",
    inputSchema: { type: "object", properties: { url: URL_PROP }, required: ["url"] },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "search",
    title: "Look things up for a document",
    description:
      "Run one of the document's lookups (listed by get_document under `lookups`), e.g. provider \"movies\" to find a film's tmdb_id before nominating it. Read-only; does not change the document.",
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
    title: "Edit a MovieBunch board",
    description:
      "Apply one or more operations to the document, all-or-nothing. Each operation is {op, params}; the allowed ops and their params come from get_document. Edits are attributed to the person behind the link (or to whoever `join`s first in the same call). Returns per-op summaries and the updated document.",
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
    title: "Create a MovieBunch board",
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

export async function handleMcp(request, api) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors() });
  if (request.method !== "POST") {
    return new Response("This MCP endpoint accepts POST (Streamable HTTP, stateless).", {
      status: 405,
      headers: { allow: "POST, OPTIONS", ...cors() },
    });
  }
  let body;
  try {
    body = await request.json();
  } catch {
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

export async function handleMessage(msg, api, origin) {
  const isNotification = msg?.id === undefined || msg?.id === null;
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return isNotification ? null : err(msg?.id ?? null, -32600, "Invalid Request");
  }
  if (isNotification) return null; // notifications/initialized etc.
  const { id, method, params = {} } = msg;
  switch (method) {
    case "initialize": {
      const requested = params.protocolVersion;
      const protocolVersion = SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0];
      return ok(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "moviebunch", title: "MovieBunch", version: "0.8.2" },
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

export async function callTool(name, args, api, origin) {
  try {
    switch (name) {
      case "get_document": {
        const ref = parseDocUrl(args.url);
        const doc = await api.read(ref);
        return toolResult({
          url: shareUrl(origin, ref, doc),
          ...(doc.fields.process
            ? { party_link: ref.space === "gp" ? shareUrl(origin, ref, doc) : `${origin}/g/${ref.space}/${ref.doc}`, party_link_note: "Step-by-step phone view of the guided pick. Share it with everyone playing; each person joins with their name." }
            : {}),
          document: doc,
          operations: api.operations(doc.type),
          lookups: api.providers(doc.type),
          markdown: await api.markdown(ref, shareUrl(origin, ref, doc)),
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
        if (out.error) return toolResult({ error: out.error }, true);
        const result = {
          results: out.results,
          version: out.document.version,
          document: out.document,
        };
        if (out.joined) {
          result.personal_link = `${shareUrl(origin, ref, out.document)}?p=${out.joined.token}`;
          result.tell_the_user = `You joined as ${out.joined.name}. Use this personal link from now on: ${result.personal_link}`;
        }
        if (out.still_loading) result.note = `${out.still_loading} item(s) are still loading details; they will fill in on their own.`;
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
          party_start_link: `${origin}/gp/swipe-match`,
          tell_the_user: `Created! Share ${url} with friends (each joins with their own name). Your personal link: ${url}?p=${out.creatorToken}`,
        });
      }
      default:
        return toolResult({ error: `Unknown tool ${name}` }, true);
    }
  } catch (e) {
    return toolResult({ error: e.message || String(e) }, true);
  }
}

// Accepts "https://moviebunch.com/AbC123/xyz789?p=token", "moviebunch.com/AbC123/xyz789", or "AbC123/xyz789".
export function parseDocUrl(input) {
  if (typeof input !== "string" || !input.trim()) throw new Error("url is required.");
  let s = input.trim();
  if (!/^https?:\/\//i.test(s)) {
    const first = s.replace(/^\/+/, "").split("/")[0];
    s = first.includes(".") ? `https://${s}` : `https://moviebunch.com/${s.replace(/^\/+/, "")}`;
  }
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error(`Not a valid MovieBunch link: ${input}`);
  }
  // Run links: /gp/<path>/<run>, /gp/<path>/<run>/<step>, …/board, …/<run>.md
  const run = u.pathname.match(/^\/gp\/([a-z0-9-]{3,40})\/([A-Za-z0-9]{6,32})(?:\/[a-z-]{2,20})?(?:\.md)?\/?$/);
  if (run) return { space: "gp", slug: run[1], doc: run[2], key: `gp/${run[2]}`, token: u.searchParams.get("p") || null };
  // v0.7 party links: /gp/<run>
  const gp = u.pathname.match(/^\/gp\/([A-Za-z0-9]{6,32})(?:\/[a-z-]{2,20})?(?:\.md)?\/?$/);
  if (gp) return { space: "gp", doc: gp[1], key: `gp/${gp[1]}`, token: u.searchParams.get("p") || null };
  // Board links (/space/doc, .md) and older party links (/g/space/doc[/step]) work too.
  const m = u.pathname.match(/^\/(?:g\/)?([A-Za-z0-9]{3,32})\/([A-Za-z0-9]{3,32})(?:\.md|\/[a-z-]{2,20})?\/?$/);
  if (!m) throw new Error(`Not a MovieBunch board link: ${input}. Expected something like https://<host>/AbC123/xYz78901`);
  return { space: m[1], doc: m[2], key: `${m[1]}/${m[2]}`, token: u.searchParams.get("p") || null };
}

function shareUrl(origin, ref, doc) {
  if (ref.space === "gp") return `${origin}/gp/${doc?.path || ref.slug || "swipe-match"}/${ref.doc}`;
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
