# Deploying and rolling back

The app runs at **https://moviebunch.com** (www redirects there) as the Cloudflare Worker **asbard**, which kept its
original name so every existing board stays put. It has one
Durable Object class (`DocObject`, binding `DOCS`) and one secret (`TMDB_TOKEN`).

## Versions

Every version that goes live gets:
1. a version bump in `package.json` and an entry in `CHANGELOG.md`,
2. a tag `vX.Y.Z` on `main`,
3. the built single-file bundle committed to the `deploy` branch, tagged `deploy-vX.Y.Z`.

`deploy-vX.Y.Z` is byte-for-byte what ran on Cloudflare, so any version can be put back exactly.
Tags are never moved or deleted, and `main` and `deploy` are never force-pushed.

The table below is the source of truth: every commit in it is on GitHub, so any version can be checked
out by its SHA even before it has a tag. Claude's sessions aren't allowed to push tags, so after a
deploy run `./scripts/tag-versions.sh` from your machine; it creates any missing tags from this table
and pushes them.

Every version has run on the same Worker (**asbard**). Up to v0.4.0 the app was called asbard; from v0.5.0 it's MovieBunch at moviebunch.com.

| Version | Source (main) | Bundle (deploy) |
| --- | --- | --- |
| v0.9.0 | `d3e86a1` | `bc54b8a` |
| v0.8.2 | `7ed563c` | `9a7e39e` |
| v0.8.1 | `1bbf5d8` | `c1eff93` |
| v0.8.0 | `eabf7f7` | `730983d` |
| v0.7.0 | `aba2890` | `b60b8d4` |
| v0.6.0 | `e23052d` | `81062d3` |
| v0.5.1 | `14eebed` | `23de9e7` |
| v0.5.0 | `e638639` | `a0ef330` |
| v0.4.0 | `9f67d22` | `29bfacb` |
| v0.3.0 | `3033fd6` | `3ef09bd` |
| v0.2.0 | `d3949c6` | `6bd0c68` |
| v0.1.0 | `0f31585` | `13086ea` |

## Deploy from your machine

```sh
git checkout vX.Y.Z          # or main
npm install
npx wrangler deploy           # TMDB_TOKEN is already stored on the Worker; set it once with `npx wrangler secret put TMDB_TOKEN`
```

## Deploy from Claude (no wrangler)

Claude's Cloudflare connector can upload a Worker but can't read GitHub directly, so:

1. `npm test && npm run bundle` → `dist/worker.mjs` and its sha256.
2. Commit that file as `worker.mjs` on the `deploy` branch, tag `deploy-vX.Y.Z`, push.
3. Through the Cloudflare API: fetch `https://raw.githubusercontent.com/danecjensen/asbard-movienight/<deploy commit>/worker.mjs`
   with Browser Rendering (`POST /accounts/{id}/browser-rendering/content`), take the text inside `<pre>`,
   decode `&lt; &gt; &quot; &#39; &nbsp; &amp;` in a single pass, and **check the sha256 matches** before uploading.
4. Upload with `PUT /accounts/{id}/workers/scripts/asbard` (multipart), metadata:
   ```json
   { "main_module": "worker.mjs", "compatibility_date": "2026-11-01",
     "bindings": [{ "type": "durable_object_namespace", "name": "DOCS", "class_name": "DocObject" }],
     "keep_bindings": ["secret_text"], "observability": { "enabled": true } }
   ```
   `keep_bindings` keeps the TMDB secret. Add `migrations` only when Durable Object classes change.
5. Load a board and confirm it renders and shows "Live".

## Roll back

- **Fastest:** Cloudflare dashboard → Workers & Pages → asbard → Deployments → roll back to an earlier version.
- **Any tagged version:** redeploy `deploy-vX.Y.Z` (steps 3–5 above), or `git checkout vX.Y.Z && npx wrangler deploy`.
- Rolling back code does not roll back board data (it lives in Durable Object storage). Keep changes to
  the stored document shape backward compatible, so older versions can still read newer boards.
