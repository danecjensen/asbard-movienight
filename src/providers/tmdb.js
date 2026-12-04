// TMDB (The Movie Database) provider: search + details (poster, trailer, overview, runtime).
// Requires env.TMDB_TOKEN — either a v4 "API Read Access Token" (long JWT) or a v3 API key.
// Attribution required by TMDB terms: the UI shows "This product uses the TMDB API but is not
// endorsed or certified by TMDB."

const API = "https://api.themoviedb.org/3";
const IMG = "https://image.tmdb.org/t/p";
const SEARCH_TTL = 60 * 60 * 6; // 6h
const DETAILS_TTL = 60 * 60 * 24 * 7; // 7d

export class ProviderError extends Error {
  name = "ProviderError";
}

function authFor(token) {
  if (!token) throw new ProviderError("Movie search isn't configured yet (TMDB_TOKEN secret is missing).");
  // v3 keys are 32 hex chars; anything else is treated as a v4 bearer token.
  if (/^[a-f0-9]{32}$/i.test(token)) return { query: `api_key=${token}`, headers: {} };
  return { query: "", headers: { Authorization: `Bearer ${token}` } };
}

async function cachedFetchJson(url, headers, ttl) {
  const cache = globalThis.caches?.default;
  const cacheKey = new Request(`https://cache.moviebunch.internal/${encodeURIComponent(url.replace(/api_key=[^&]+/, ""))}`);
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return hit.json();
    } catch {} // caching is best-effort (e.g. unavailable on *.workers.dev)
  }
  const res = await fetch(url, { headers: { accept: "application/json", ...headers } });
  if (!res.ok) {
    if (res.status === 401) throw new ProviderError("TMDB rejected the API token.");
    if (res.status === 404) throw new ProviderError("TMDB has no movie with that id.");
    throw new ProviderError(`TMDB request failed (${res.status}).`);
  }
  const data = await res.json();
  if (cache) {
    await cache
      .put(
      cacheKey,
      new Response(JSON.stringify(data), {
        headers: { "content-type": "application/json", "cache-control": `max-age=${ttl}` },
      }),
      )
      .catch(() => {});
  }
  return data;
}

function buildUrl(path, params, auth) {
  const qs = new URLSearchParams(params).toString();
  return `${API}${path}?${[qs, auth.query].filter(Boolean).join("&")}`;
}

export function posterUrl(path, size = "w500") {
  return path ? `${IMG}/${size}${path}` : null;
}

export async function searchMovies(query, env, { year, limit = 8 } = {}) {
  const auth = authFor(env.TMDB_TOKEN);
  const params = { query, include_adult: "false", language: "en-US", page: "1" };
  if (year) params.year = String(year);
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

export async function movieDetails(id, env) {
  const auth = authFor(env.TMDB_TOKEN);
  const data = await cachedFetchJson(
    buildUrl(`/movie/${encodeURIComponent(id)}`, { language: "en-US", append_to_response: "videos,credits" }, auth),
    auth.headers,
    DETAILS_TTL,
  );
  return {
    tmdb_id: data.id,
    title: data.title,
    year: data.release_date ? Number(data.release_date.slice(0, 4)) : null,
    overview: truncate(data.overview, 900),
    tagline: data.tagline || null,
    directors: (data.credits?.crew || []).filter((c) => c.job === "Director").map((c) => c.name).slice(0, 2),
    cast: (data.credits?.cast || []).slice(0, 5).map((c) => c.name),
    rating: data.vote_count >= 20 && data.vote_average ? Math.round(data.vote_average * 10) / 10 : null,
    runtime: data.runtime || null,
    genres: (data.genres || []).map((g) => g.name).slice(0, 3),
    poster_url: posterUrl(data.poster_path, "w500"),
    backdrop_url: posterUrl(data.backdrop_path, "w780"),
    trailer_url: pickTrailer(data.videos?.results || []),
    tmdb_url: `https://www.themoviedb.org/movie/${data.id}`,
  };
}

export function pickTrailer(videos) {
  const yt = videos.filter((v) => v.site === "YouTube" && v.key);
  const score = (v) => (v.type === "Trailer" ? 4 : v.type === "Teaser" ? 2 : 0) + (v.official ? 1 : 0);
  const best = yt.sort((a, b) => score(b) - score(a))[0];
  return best ? `https://www.youtube.com/watch?v=${best.key}` : null;
}

function truncate(s, n) {
  if (!s) return "";
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}
