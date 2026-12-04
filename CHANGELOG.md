# Changelog

Each version that has been live has two git tags:
`vX.Y.Z` on `main` (the source) and `deploy-vX.Y.Z` on `deploy` (the exact bundle that ran on Cloudflare).
See [DEPLOYING.md](DEPLOYING.md) for how to deploy or roll back.

## v0.9.0 (2026-12-03)
Open a movie to see everything about it.
- On a party board, tap any movie in the pot to open it: tagline, full description, director, cast, genres, runtime, year, TMDB rating, trailer, and a link to TMDB. Tap again to close. The pick shows all of it.
- Movie details now include director, top cast, tagline and TMDB rating (fetched with the credits). Opened suggestions on regular boards show them too.
- Movies added before this version get the new details filled in the first time their board is opened.

## v0.8.2 (2026-12-03)
The host lands on the board.
- Once the host's 2 movies are in, they go to the party's board: the movies in the pot, who's here, and Start once a friend joins.
- The party link lives under **Invite friends** (with Share and Copy), not on the host's screens. While the host is alone, the board's main button opens that menu.
- The step tracker shows "Suggest" as the current step while the lobby is open (it showed every step as done), and the waiting line says "Waiting for friends to join" when you're alone.

## v0.8.1 (2026-12-03)
Fixes for inviting friends to a Swipe match.
- A Swipe match can't start with one person. Before, a host alone could tap Start, and one of their own 2 movies won instantly, which locked out anyone who opened the link later. Now the host's main button is "Send the party link" until someone joins.
- Friends who open the link while the pot is still open (the lobby, or the suggest step after the host started) join as players and go straight to adding their 2 movies. Only people who arrive after swiping begins just watch, and they're offered a link to start a new party.
- The invite screen says what happens: add your name, then 2 movies; the button reads "Next: add my 2 movies".

## v0.8.0 (2026-12-03)
Named guided paths, secret runs, and a party that's only about the movie.
- Guided paths are named workflows. Swipe match is built in at `/gp/swipe-match` (`/start` still opens it); anyone can name their own, like `/gp/danes-movie-nights`.
- Each start is a run with its own 8-character secret id: `/gp/<path>/<run>`, steps `…/<run>/<step>`, board `…/<run>/board`. A run only answers at its own path. v0.7 links (`/gp/<id>`) redirect.
- Swipe match: everyone adds exactly 2 movies to the pot; the host no longer picks a number. People add their 2 as soon as they join, while the lobby is open.
- Movies in the pot aren't votes. The party board shows only the What folder (the pot, then the pick): no nights, notes, activity, Vote or "Pick for the night".
- Parties no longer record a date. "Everyone said yes" replaces "everyone swiped right", since your own movies count as a yes.

## v0.7.0 (2026-12-03)
Guided paths at `/gp/<id>`, focused on Swipe match.
- Each party gets one short, unguessable id: party link `/gp/<id>`, steps `/gp/<id>/<step>`, full board `/gp/<id>/board`, text view `/gp/<id>.md`.
- `/start` opens Swipe match directly. Other processes, and the board's own guided-pick entry, are no longer referenced in the flow (their code and URLs remain).
- A party records tonight as its night, so the board says "It's set: *The Matrix* on Thursday, Dec 3."
- Swipe polish: the search box clears after adding a movie; a light haptic tap on swipe (Android).
- Older `/g/<space>/<doc>` party links keep working; `/g` and `/gp` redirect to `/start`.

## v0.6.0 (2026-12-03)
Movie parties: guided picks as phone-first, step-by-step workflows with their own URLs.
- Start pages: `/start` lists the processes; `/start/swipe`, `/start/egger`, `/start/slips` open one (`/g` and `/g/<process>` redirect there).
- Lobby: the host gets one party link (`/g/<board>`) to share; friends tap it, add their name, and they're in. The host starts when everyone's here. Latecomers can watch.
- Wizard: one task per screen at its own URL (`/g/<board>/join`, `lobby`, `suggest`, `swipe`, `cut`, `veto`, `vote`, `tiebreak`, `wait`, `result`). Reloading or reopening the link lands on your current step; phones move on together.
- Mobile-first: big tap targets, the main button pinned at the bottom, swipe by dragging, buttons or arrow keys, share via the phone's share sheet.
- The board's guided-pick panel shows the lobby and links to the phone view; agents get the party link and can open a lobby (`lobby: true`, `begin_guided_pick`).
- `scripts/party-check.mjs` plays a full two-phone party through the real UI.

## v0.5.1 (2026-12-03)
- Old system lines in board histories (from v0.1–v0.3) are no longer sent to browsers or agents.
- Config and docs reflect that moviebunch.com runs on the original Worker, so every existing board is kept.

## v0.5.0 (2026-12-03)
The app is now **MovieBunch 🍿**, at its own address, **moviebunch.com**.
- New name everywhere people and AIs see it: wordmark, page titles, popcorn favicon, landing page, MCP server name and descriptions, text view, error messages.
- Served at moviebunch.com (www redirects to it). Every existing board and link keeps working.
- Phone header fits on one line (connection status shows as a dot).

## v0.4.0 (2026-12-02)
Guided picks: optional step-by-step ways to choose the movie. Boards without one work exactly as before.
- Presets: **Swipe match** (suggest up to N each, swipe right or left on the others'; a unanimous yes is a match), **The Egger** (suggest one each, take turns cutting until one is left), **Written slips** (anonymous nominations, one secret veto each, vetoers sit out a 2-1 points vote, tiebreakers: second choices, vetoers, non-supporters, then a draw).
- Custom processes: tell your AI your group's rules with your board link; it builds them from suggest, swipe, cut, veto, vote and draw steps.
- Steps advance when everyone's in; anyone can skip ahead or end. The winner becomes the board's pick.
- Secrets stay secret on the server: suggestions while being collected, who suggested what, swipes, veto slips, ballots and who vetoed are never sent to anyone else.
- New components: step tracker, swipe deck (drag, buttons or arrow keys), turn-by-turn cut list, veto slip, ranked ballot, tie-breaking vote, result with history.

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
