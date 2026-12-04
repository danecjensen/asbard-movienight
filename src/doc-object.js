// One Durable Object per document. Holds the doc + secrets, serializes edits, runs enrichment,
// and pushes live updates to every open browser over (hibernatable) WebSockets.

import { DurableObject } from "cloudflare:workers";
import { applyEnrichment, createDoc, markdownOf, publicDoc, resolveActor, runOperations } from "./engine.js";
import { getType } from "./types/index.js";
import { UserError, timeout } from "./util.js";

const ENRICH_WAIT_MS = 2000;

export class DocObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.state = null; // {doc, secrets}
    ctx.blockConcurrencyWhile(async () => {
      const stored = (await ctx.storage.get("state")) || null;
      this.state ??= stored; // (Cloudflare blocks other events until this finishes; ??= keeps tests honest too)
    });
  }

  async create({ type, title, timezone, creatorName, party = false, path = null }) {
    if (this.state) throw new UserError("Document already exists.", 409);
    const { doc, secrets, creatorToken } = createDoc({ type, title, timezone, creatorName, party });
    if (path) doc.path = path; // the guided path this run belongs to
    this.state = { doc, secrets };
    await this.save();
    return { creatorToken };
  }

  // Guided paths (named workflows) live in this namespace too, under the key "path/<slug>".
  async claimPath(def) {
    const existing = await this.ctx.storage.get("path");
    if (existing) throw new UserError("That name is taken. Try another.", 409);
    await this.ctx.storage.put("path", def);
    return def;
  }

  async readPath() {
    return (await this.ctx.storage.get("path")) || null;
  }

  exists() {
    return !!this.state;
  }

  read(token) {
    this.mustExist();
    this.refreshMovieDetails();
    const actor = resolveActor(this.state.doc, this.state.secrets, token);
    return publicDoc(this.state.doc, { actor });
  }

  markdown(url, token = null) {
    this.mustExist();
    const actor = resolveActor(this.state.doc, this.state.secrets, token);
    return markdownOf(this.state.doc, { url, actor });
  }

  // Movies added before details included directors and cast (v0.9.0) get them filled in, once,
  // the first time the board is opened. Live viewers see them appear.
  refreshMovieDetails() {
    if (this.refreshed) return;
    this.refreshed = true;
    const def = getType(this.state.doc.type);
    const stale = (this.state.doc.fields.nominations || []).filter((n) => n.status === "ready" && n.movie?.tmdb_id && !Array.isArray(n.movie.cast));
    if (!stale.length || !def.enrich) return;
    const jobs = stale.map((n) =>
      def.enrich({ kind: "movie_details", nomination_id: n.id, tmdb_id: n.movie.tmdb_id }, this.env).then(async (applyFn) => {
        const n2 = this.state.doc.fields.nominations.find((x) => x.id === n.id);
        if (!n2 || n2.status !== "ready") return;
        const keep = { movie: n2.movie, status: n2.status, error: n2.error };
        applyEnrichment(this.state.doc, applyFn);
        if (n2.status !== "ready") { Object.assign(n2, keep); if (keep.error === undefined) delete n2.error; return; } // lookup failed: keep what we had
        await this.save();
        this.broadcast();
      }),
    );
    this.ctx.waitUntil(Promise.allSettled(jobs));
  }

  // Full apply cycle: validate/prepare/apply atomically, save, broadcast, then enrich.
  async apply({ ops, token, via = "web", agent = null }) {
    this.mustExist();
    try {
      return await this._apply({ ops, token, via, agent });
    } catch (err) {
      // Errors cross the RPC boundary as plain Errors; keep status in the message for the Worker.
      if (err instanceof UserError) return { error: err.message, status: err.status };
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
      const jobs = out.enrich.map((task) =>
        def.enrich(task, this.env).then(async (applyFn) => {
          if (applyEnrichment(this.state.doc, applyFn)) {
            await this.save();
            this.broadcast();
          }
        }),
      );
      const all = Promise.allSettled(jobs);
      this.ctx.waitUntil(all);
      const finished = await Promise.race([all.then(() => true), timeout(ENRICH_WAIT_MS, false)]);
      if (!finished) pending = this.state.doc.fields.nominations?.filter((n) => n.status === "loading").length || 0;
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

  // WebSocket for live updates. The personal token (if any) rides along so each socket sees "you".
  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    if (!this.state) return new Response("Not found", { status: 404 });
    const token = new URL(request.url).searchParams.get("p") || null;
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ token });
    server.send(JSON.stringify({ type: "doc", doc: this.read(token) }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    if (message === "ping") ws.send("pong");
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code, "bye");
    } catch {}
  }

  broadcast() {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const { token } = ws.deserializeAttachment() || {};
        ws.send(JSON.stringify({ type: "doc", doc: this.read(token) }));
      } catch {}
    }
  }

  async save() {
    await this.ctx.storage.put("state", this.state);
  }

  mustExist() {
    if (!this.state) throw new UserError("Document not found.", 404);
  }
}
