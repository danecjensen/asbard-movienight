# Changelog

Each version that has been live has two git tags:
`vX.Y.Z` on `main` (the source) and `deploy-vX.Y.Z` on `deploy` (the exact bundle that ran on Cloudflare).
See [DEPLOYING.md](DEPLOYING.md) for how to deploy or roll back.

## v0.3.0 (2026-11-30)
Craft design system.
- Lists are colored file folders (When, What, Notes, Activity) holding white tiles; Fraunces, Hanken Grotesk, JetBrains Mono.
- Each person has a crayon color; nights and movies repeat the same row of people.
- What folder: the current leader (or a tie, or the pick) as a large card, then the other suggestions.
- Gutters on every side; phones stack the folders with a sticky row of section buttons.

## v0.2.0 (2026-11-30)
Board redesign after Tufte and Trello.
- One sentence at the top states the answer in words and numbers.
- Person markers as small multiples on every night and movie.
- Activity shows movie titles and readable dates; tied movies share a rank.

## v0.1.0 (2026-11-30)
First live version.
- Movie night board: nights and availability, movie nominations with TMDB posters, trailers and descriptions, voting, the pick, notes.
- MCP server at `/mcp` (get_document, search, apply_operations, create_document); personal links identify who is editing.
- One Durable Object per board, live updates over WebSockets, markdown copy at `<board>.md`.
