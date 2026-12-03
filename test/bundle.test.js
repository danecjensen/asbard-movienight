// The single-file deploy bundle must behave like src/: build it, load it, and drive it through /mcp.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBundle } from "../scripts/bundle.mjs";
import { installFakeTmdb } from "./helpers.js";

installFakeTmdb();

test("bundle loads and serves the movie-night flow end to end", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moviebunch-bundle-"));
  const file = join(dir, "worker.mjs");
  writeFileSync(file, buildBundle());
  const mod = await import(file);
  const worker = mod.default;

  // In-memory Durable Object namespace using the bundle's own DocObject.
  const objects = new Map();
  const env = { TMDB_TOKEN: "test" };
  env.DOCS = {
    idFromName: (n) => n,
    get(id) {
      if (!objects.has(id)) {
        const store = new Map();
        const ctx = {
          storage: { get: async (k) => structuredClone(store.get(k)), put: async (k, v) => void store.set(k, structuredClone(v)) },
          blockConcurrencyWhile: (fn) => fn(),
          acceptWebSocket() {},
          getWebSockets: () => [],
          waitUntil() {},
        };
        objects.set(id, new mod.DocObject(ctx, env));
      }
      return objects.get(id);
    },
  };

  const call = async (name, args) => {
    const res = await worker.fetch(
      new Request("https://moviebunch.test/mcp", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }),
      env,
      {},
    );
    const j = await res.json();
    return JSON.parse(j.result.content[0].text);
  };

  const created = await call("create_document", { type: "movie-night", your_name: "Dane" });
  const edit = await call("apply_operations", {
    url: created.personal_link,
    operations: [{ op: "nominate", params: { movies: [{ tmdb_id: 949 }] } }],
  });
  assert.equal(edit.document.fields.nominations[0].movie.title, "Heat");

  const page = await worker.fetch(new Request(created.personal_link), env, {});
  assert.equal(page.status, 200);
  const app = await (await worker.fetch(new Request("https://moviebunch.test/app.js"), env, {})).text();
  assert.doesNotThrow(() => new Function(app), "client script parses");
});
