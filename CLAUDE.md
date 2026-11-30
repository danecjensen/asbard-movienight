# asbard — notes for agents

- Plain ES modules on Cloudflare Workers; **no runtime dependencies** — keep it that way unless asked.
- `npm test` must pass before every commit. Tests run the real Worker + DocObject in Node with a fake TMDB (`test/helpers.js`).
- Doc types live in `src/types/`. Operations: JSON-schema `params`, optional async `prepare` (may call providers), pure synchronous `apply` (mutates the copy it gets, returns `{summary, enrich?}`), throw `UserError` for anything the user/agent should fix.
- Never put provider data (poster URLs, descriptions) into op params — agents send ids; `enrich` fetches the facts.
- `publicDoc()` must never include tokens/secrets.
- Error messages are read by AI agents: say what was wrong and what to do instead.
