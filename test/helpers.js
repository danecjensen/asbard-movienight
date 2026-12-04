// Test helpers: a fake TMDB (via a fetch mock) and an in-memory Durable Object namespace,
// so the real Worker + DocObject code runs end-to-end under `node --test`.

import { DocObject } from "../src/doc-object.js";

export const MOVIES = {
  949: { id: 949, title: "Heat", release_date: "1995-12-15", runtime: 170, overview: "Obsessive master thief Neil McCauley leads a top-notch crew.", poster_path: "/heat.jpg", backdrop_path: "/heatb.jpg", genres: [{ name: "Crime" }, { name: "Drama" }], popularity: 50 },
  27205: { id: 27205, title: "Inception", release_date: "2010-07-15", runtime: 148, overview: "Cobb, a skilled thief who commits corporate espionage by infiltrating the subconscious.", poster_path: "/inc.jpg", backdrop_path: null, genres: [{ name: "Sci-Fi" }], popularity: 90 },
  603: { id: 603, title: "The Matrix", release_date: "1999-03-31", runtime: 136, overview: "Set in the 22nd century, The Matrix tells the story of a computer hacker.", poster_path: "/matrix.jpg", backdrop_path: null, genres: [{ name: "Action" }], popularity: 80 },
  1124: { id: 1124, title: "The Prestige", release_date: "2006-10-17", runtime: 130, overview: "A mysterious story of two magicians.", poster_path: "/prestige.jpg", backdrop_path: null, genres: [{ name: "Drama" }], popularity: 60 },
  155: { id: 155, title: "The Dark Knight", release_date: "2008-07-16", runtime: 152, overview: "Batman raises the stakes in his war on crime.", poster_path: "/tdk.jpg", backdrop_path: null, genres: [{ name: "Action" }], popularity: 95 },
  11000: { id: 11000, title: "Heat", release_date: "1972-10-06", runtime: 100, overview: "A 1972 film.", poster_path: null, backdrop_path: null, genres: [], popularity: 2 },
};

export const calls = [];

export function installFakeTmdb({ delayMs = 0 } = {}) {
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    calls.push(url.pathname + url.search);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (url.hostname !== "api.themoviedb.org") throw new Error(`unexpected fetch ${url}`);
    if (url.pathname === "/3/search/movie") {
      const q = url.searchParams.get("query").toLowerCase();
      const year = url.searchParams.get("year");
      const results = Object.values(MOVIES)
        .filter((m) => m.title.toLowerCase().includes(q))
        .filter((m) => !year || m.release_date.startsWith(year))
        .sort((a, b) => b.popularity - a.popularity);
      return Response.json({ results });
    }
    const m = url.pathname.match(/^\/3\/movie\/(\d+)$/);
    if (m) {
      const movie = MOVIES[m[1]];
      if (!movie) return new Response("{}", { status: 404 });
      return Response.json({
        ...movie,
        tagline: `The ${movie.title} tagline.`,
        vote_average: 7.84,
        vote_count: 1200,
        credits: {
          crew: [{ job: "Producer", name: "Pat Producer" }, { job: "Director", name: `Director of ${movie.title}` }],
          cast: ["Ann", "Bo", "Cy", "Di", "Ed", "Flo"].map((n) => ({ name: `${n} ${movie.id}` })),
        },
        videos: {
          results: [
            { site: "YouTube", key: "teaser1", type: "Teaser", official: true },
            { site: "YouTube", key: `trailer${movie.id}`, type: "Trailer", official: true },
          ],
        },
      });
    }
    return new Response("{}", { status: 404 });
  };
}

class FakeStorage {
  constructor() {
    this.map = new Map();
  }
  async get(k) {
    return structuredClone(this.map.get(k));
  }
  async put(k, v) {
    this.map.set(k, structuredClone(v));
  }
}

export function fakeEnv(extra = {}) {
  const objects = new Map();
  const env = { TMDB_TOKEN: "test-bearer-token", ...extra };
  env.DOCS = {
    idFromName: (name) => name,
    get(id) {
      if (!objects.has(id)) {
        const ctx = {
          storage: new FakeStorage(),
          blockConcurrencyWhile: (fn) => fn(),
          acceptWebSocket() {},
          getWebSockets: () => [],
          waitUntil() {},
        };
        objects.set(id, new DocObject(ctx, env));
      }
      return objects.get(id);
    },
  };
  return env;
}

export async function rpc(worker, env, method, params, id = 1) {
  const res = await worker.fetch(
    new Request("https://moviebunch.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
    env,
    {},
  );
  return res.json();
}

export async function tool(worker, env, name, args) {
  const out = await rpc(worker, env, "tools/call", { name, arguments: args });
  const payload = JSON.parse(out.result.content[0].text);
  return { isError: out.result.isError, ...payload };
}
