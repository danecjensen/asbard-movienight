# asbard — notes for agents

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
- Browser code lives in `src/client.js` (a real module, served via `clientMain.toString()`), not in strings.
