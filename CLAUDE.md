# MovieBunch 🍿 — notes for agents

MovieBunch (https://moviebunch.com) is a movie-night board that friends and their AI agents edit together.

## Version control (always)
- Every change is a commit on `main` with a clear message; `npm test` passes first. Push after each commit.
- Every deploy: bump `package.json` version (patch = fixes, minor = features), add a `CHANGELOG.md` entry, build with `npm run bundle`, commit the bundle to the `deploy` branch as `worker.mjs`, push both branches, deploy that exact commit (see DEPLOYING.md), then add a row to DEPLOYING.md's version table (version, main SHA, deploy SHA) and push. Push tags `vX.Y.Z` / `deploy-vX.Y.Z` if allowed; if the push is refused, tell Dane to run `./scripts/tag-versions.sh`.
- Never force-push `main` or `deploy`; never move or delete a tag.
- Keep the stored document shape backward compatible so rolling back code never breaks existing boards.

## Code

- Plain ES modules on Cloudflare Workers; **no runtime dependencies** — keep it that way unless asked.
- `npm test` must pass before every commit. Tests run the real Worker + DocObject in Node with a fake TMDB (`test/helpers.js`).
- Doc types live in `src/types/`. Operations: JSON-schema `params`, optional async `prepare` (may call providers), pure synchronous `apply` (mutates the copy it gets, returns `{summary, enrich?}`), throw `UserError` for anything the user/agent should fix.
- Never put provider data (poster URLs, descriptions) into op params — agents send ids; `enrich` fetches the facts.
- `publicDoc()` must never include tokens/secrets.
- Error messages are read by AI agents: say what was wrong and what to do instead.

## UI rules (Craft design system, Tufte/Trello structure)
- Visual language: Craft (paper #FCF7F4 with grain; Fraunces for big statements, Hanken Grotesk for UI, JetBrains Mono for numbers/meta; 1px ink outlines; pill buttons; bright red #EE6B3A only for the primary action).
- Lists are Craft file folders (pale fill + tab + ink outline) holding white 14px-radius tiles. When=sky, What=butter, Notes=lilac, Activity=stone.
- The top sentence states the current answer in words and numbers; movie titles in it are italic. Keep it true for every state (empty, partial, tied, decided).
- Every person has one crayon color. Night and movie tiles repeat the same row of person markers in participant order (small multiples): filled in their color = yes, dashed and empty = not yet.
- The What folder leads with the current leader (or "Tied for the lead", or "The pick"), then "Suggested" for everything else.
- Generous gutters: `--gutter: clamp(24px, 5vw, 64px)` on every side. Phones stack the folders with a sticky row of section pills.
- Guided picks (`src/process.js`) stay in the background: the board looks and works as before unless someone starts one. Their components (step tracker, swipe deck, cut turns, veto slip, ranked ballot, tiebreak) live in `guidePanel()` in `src/client.js`.
- Secrets are stripped on the server per viewer (`publicProcess`, `redactNominations`). Never send slips, ballots, swipes, who suggested an anonymous movie, or who vetoed; show counts instead of names wherever names would reveal them.
- Guided paths are named workflows; each use is a run. Built-in path `swipe-match` (`/start` opens it); anyone can name their own via `POST /api/paths` (definition stored in the DO keyed `path/<slug>`, first come first served). Path page `/gp/<path>` starts a run. A run is a board stored under `gp/<run>` (8-character random id, unguessable on purpose: the link is the way in) with `doc.party = true` and `doc.path = <slug>`. Run link `/gp/<path>/<run>`, each wizard step `…/<run>/<step>`, the board `…/<run>/board`, text `…/<run>.md`. A run answers only at its own path. v0.7 links `/gp/<run>` redirect to `/gp/swipe-match/<run>`. The step is always derived from the board state (`wzStep()` in `src/client.js`); the URL just reflects it.
- A party is only about **what** to watch: no dates, no notes, no activity; its board shows the What folder alone (`partyWhat()`: "In the pot", then "The pick"). Movies in a guided pick's pot are not votes, so no Vote or "Pick for the night" buttons there.
- Swipe match: everyone adds exactly 2 movies (`exact: true`); the host gets no option. The first suggest step is open during the lobby, so people add their 2 as soon as they join; own movies count as a yes in the swipe. Once the host's 2 are in, the host goes to the board (`…/<run>/board`), not a wizard waiting room; the party link lives only in the board's **Invite friends** menu. It needs at least 2 people (`min_people`) to begin, so nobody's own movie wins alone. People can join as players until the first suggest step ends (`canJoin()`), then only watch.
- For now the party flow is **Swipe match only**: don't link or mention The Egger, Written slips, custom processes, or the board's "Use a guided pick…" entry (`SHOW_BOARD_GUIDED_ENTRY = false`) in the workflow. Keep their code; `/start/egger`, `/start/slips` and older `/g/<space>/<doc>` links still work, unlisted.
- The wizard is mobile-first: one task per screen, the main action pinned in the bottom bar (`.wz-actions`), tap targets of at least 48px.
- Party check: `node --import ./test/stubs/register.js scripts/party-check.mjs` plays a two-phone Swipe match through the real UI.
- Visual check: `node --import ./test/stubs/register.js scripts/preview.mjs [full|decided|empty]` saves screenshots to `dist/preview/`.
- Browser code lives in `src/client.js` (a real module, served via `clientMain.toString()`), not in strings.
