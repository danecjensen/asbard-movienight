# MovieBunch 🍿

**https://moviebunch.com** — plan movie night with friends, and let your AI do the typing.

Pick a night everyone can make, suggest movies (posters, trailers and descriptions pulled in from TMDB),
vote, or play a guided pick like Swipe match. Tell Claude or ChatGPT *"I can do Wednesday or Thursday,
and here are my top 5 movies"* with your board link, and it updates the board for you.

## How it works

```
browser ──HTTP/WebSocket──┐
                          ├──► Worker (src/index.js) ──► DocObject (one Durable Object per doc)
Claude/ChatGPT ──/mcp─────┘                                  │  state + edit log + live sockets
                                                             └──► TMDB (lookups + enrichment, cached)
```

- **Doc types** (`src/types/*.js`) declare: fields, named **operations** (validated params,
  optional async `prepare`, pure `apply`), **providers** (read-only lookups like `movies`), and
  **enrich** (fills in poster/trailer/overview after an edit is saved).
- **Edits are atomic**: validate → prepare → apply to a copy. Any failure changes nothing.
- **Enrichment** runs after the save. The response waits up to 2.5s so agents usually get full
  cards back; anything slower fills in live for everyone.
- **Identity = personal link.** `moviebunch.com/<space>/<doc>?p=<token>` tells the server who is
  acting, so “I can do Wednesday” lands on the right person. Links without `?p=` can `join`.
- **Agents without the connector** can still read the doc: every page is also served as
  markdown at `/<space>/<doc>.md` and the page itself points to `/mcp`.

## The board

Built on the Craft design system. One sentence at the top states the answer ("*Heat* leads with 3 votes, and Wednesday, Dec 2 works for 4 of 5"). Below it, colored file folders hold the nights (When), the movies (What: the current leader first, then suggestions), notes and activity. Every person has a crayon color, and every night and movie repeats the same row of people, so you can compare them at a glance.

## Movie parties

At a party, open **moviebunch.com/start** to play **Swipe match**: everyone adds 2 movies to the pot on their phone,
then swipes yes or no on everyone else's (your own 2 count as a yes). A movie everyone said yes to is a match.

A **guided path** is a named workflow. Swipe match is built in at `moviebunch.com/gp/swipe-match`, and anyone can name
their own, like `moviebunch.com/gp/danes-movie-nights`. Each time someone starts a path, that's a **run**: its own party
with a short secret id, `moviebunch.com/gp/<path>/<run>`. Many people can use one path; only people with a run's link can
get into that run. Each step has its own URL (`/gp/<path>/<run>/suggest`, `…/swipe`, …), and everyone moves on together.
A run's board, at `…/<run>/board`, shows only the movies in the pot and then the pick.

## Guided picks (optional)

A board can pick its movie with a guided process instead of free voting: **Swipe match**, **The Egger**, **Written slips**, or your group's own rules (tell your AI, and it assembles them from suggest, swipe, cut, veto, vote and draw steps). Secret steps stay secret on the server. Engine: `src/process.js`. Without a guided pick, nothing changes.

## MCP server

`POST /mcp` — Streamable HTTP, stateless, no sign-in. Four tools that work for every doc type:

| tool | what it does |
| --- | --- |
| `get_document(url)` | content, computed summary, who “you” are, today’s date, allowed ops + lookups |
| `search(url, provider, query)` | e.g. `movies` → candidates with `tmdb_id` |
| `apply_operations(url, operations[])` | all-or-nothing edits, attributed to the link’s person |
| `create_document(type, your_name)` | returns share + personal links |

**Add to Claude:** Settings → Connectors → Add custom connector → URL `https://moviebunch.com/mcp`
(or your `*.workers.dev/mcp` URL), authentication “No sign in”.

## Movie night operations

`set_availability`, `add_date_options`, `remove_date_option`, `nominate`, `withdraw_nomination`,
`vote`, `unvote`, `decide`, `add_note`, `rename` — plus the engine’s `join`.

## Develop

```sh
npm test            # runs the Worker + Durable Object end to end in Node with a fake TMDB
npm i && npx wrangler dev
```

No runtime dependencies — the Worker is plain ES modules.

## Versions

See [CHANGELOG.md](CHANGELOG.md). Every live version is tagged (`vX.Y.Z` for the source, `deploy-vX.Y.Z` for the exact bundle), and [DEPLOYING.md](DEPLOYING.md) explains how to deploy or roll back.

## Deploy (Cloudflare)

1. Secret: `TMDB_TOKEN` = your TMDB API Read Access Token (themoviedb.org → Settings → API).
   Dashboard → Workers → asbard (the Worker behind moviebunch.com) → Settings → Variables and Secrets, or `npx wrangler secret put TMDB_TOKEN`.
2. Deploy: either connect this repo under Workers → Create → Import a repository (deploys on every
   push), or run `npx wrangler deploy`.
3. The `routes` block in `wrangler.jsonc` serves the app at `moviebunch.com` and `www.moviebunch.com` (a zone on this account). The Worker keeps its original name, `asbard`, so existing boards stay put.

TMDB’s API is free for non-commercial use with attribution (shown in the page footer);
commercial use needs a license from TMDB.

## Adding a doc type

Copy `src/types/movie-night.js`, register it in `src/types/index.js`, add tests. The MCP tools and
web routes pick it up automatically (the UI renderer in `src/ui.js` is currently movie-night only).
