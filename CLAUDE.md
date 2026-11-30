# asbard — notes for agents

- Plain ES modules on Cloudflare Workers; **no runtime dependencies** — keep it that way unless asked.
- `npm test` must pass before every commit. Tests run the real Worker + DocObject in Node with a fake TMDB (`test/helpers.js`).
- Doc types live in `src/types/`. Operations: JSON-schema `params`, optional async `prepare` (may call providers), pure synchronous `apply` (mutates the copy it gets, returns `{summary, enrich?}`), throw `UserError` for anything the user/agent should fix.
- Never put provider data (poster URLs, descriptions) into op params — agents send ids; `enrich` fetches the facts.
- `publicDoc()` must never include tokens/secrets.
- Error messages are read by AI agents: say what was wrong and what to do instead.

## UI rules (Tufte + Trello)
- The top sentence states the current answer in words and numbers. Keep it true for every state (empty, partial, tied, decided).
- Date and movie cards repeat the same row of person markers, in participant order (small multiples). Filled = yes, hollow = not yet.
- Red (`--red`) is data ink only: the leading date/movie and the final pick. Don't use it for buttons or decoration.
- Toggles are outlined, never filled; the markers should stay the heaviest ink on a card.
- Lists sit side by side like a Trello board; under 760px they swipe sideways with a sticky list nav.
- Browser code lives in `src/client.js` (a real module, served via `clientMain.toString()`), not in strings.
