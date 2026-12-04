// Web UI: server-rendered shells + a small vanilla JS client. The page body starts as the
// document's markdown (so link fetchers and agents can read it), then the client renders the
// live view and keeps it in sync over a WebSocket.

import { escapeHtml } from "./util.js";
import { clientMain } from "./client.js";
import { PRESETS } from "./process.js";

const TMDB_NOTICE = "This product uses the TMDB API but is not endorsed or certified by TMDB.";

function shell({ title, head = "", body, bodyClass = "" }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#FCF7F4">
<title>${escapeHtml(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400;1,9..144,400&family=Hanken+Grotesk:wght@400;600&family=JetBrains+Mono:wght@500&display=swap">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E%F0%9F%8D%BF%3C/text%3E%3C/svg%3E">
<link rel="stylesheet" href="/app.css">
${head}
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ""}>
${body}
</body>
</html>`;
}


export function landingPage(types, origin = "https://moviebunch.com") {
  const options = types.map((t) => `<option value="${t.type}">${escapeHtml(t.label)}</option>`).join("");
  return shell({
    title: "MovieBunch \u{1F37F} Plan movie night together, with your AI",
    head: `<meta name="description" content="Plan movie night with friends. Pick a night, suggest movies, and let your AI update the board for you.">`,
    body: `<main class="landing">
  <a class="wordmark" href="/">MovieBunch <span aria-hidden="true">&#x1F37F;</span></a>
  <h1>Plan movie night <em>together</em>.</h1>
  <p class="cta-row"><a class="pill primary big" href="/start">Start a movie party</a><span class="muted">Everyone suggests a few movies on their phone, then swipes. A movie everyone likes wins.</span></p>
  <p class="lede">Make a board, send the link to friends, and tell Claude or ChatGPT “I can do Wednesday or Thursday, and my top five are Heat, Inception, The Matrix, Arrival and Spirited Away.” Your nights and picks show up for everyone, posters and trailers included.</p>
  <form id="create" class="create">
    <span class="tab">New board</span>
    <label>Planning
      <select name="type">${options}</select>
    </label>
    <label>Title
      <input name="title" placeholder="Friday movie night" maxlength="120">
    </label>
    <label>Your name
      <input name="name" placeholder="Dane" required maxlength="60" autocomplete="given-name">
    </label>
    <div><button type="submit" class="pill primary">Create board</button></div>
    <p class="err" hidden></p>
  </form>
  <section class="how">
    <h2>With an AI agent</h2>
    <p>Add <code>${escapeHtml(origin)}/mcp</code> as a custom connector in Claude (or an MCP app in ChatGPT). Then paste your personal board link into the chat and say what you want.</p>
  </section>
</main>
<script>
document.getElementById("create").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const err = e.target.querySelector(".err");
  err.hidden = true;
  const res = await fetch("/api/docs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: f.get("type"), title: f.get("title"), name: f.get("name"),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  });
  const data = await res.json();
  if (!res.ok) { err.textContent = data.error; err.hidden = false; return; }
  location.href = data.personal_url;
});
</script>`,
  });
}

// Start a movie party. /start opens Swipe match (the only party path for now); /start/<preset> opens a specific
// process (unlisted); /g, /g/<preset> and /gp redirect here. The list view (key = null) is kept for later.
// The page for a guided path (/start, /gp/<path>): start a new run of it. A named path is the user's own,
// reusable link; each time someone starts it, that's a new run with its own secret link.
export function startPage(presets, key, origin, { path = null } = {}) {
  const pick = key ? presets[key] : null;
  const named = path && !path.built_in;
  const pathUrl = path ? `${origin}/gp/${path.slug}` : null;
  const cards = Object.entries(presets)
    .map(([k, p]) => `<a class="start-card" href="/start/${k}"><span class="pname">${escapeHtml(p.name)}</span><span class="pblurb">${escapeHtml(p.blurb)}</span></a>`)
    .join("");
  const body = pick
    ? `<main class="start">
  <a class="wordmark" href="/">MovieBunch <span aria-hidden="true">&#x1F37F;</span></a>
  <p class="start-kicker">${named ? `A ${escapeHtml(pick.name)} movie party` : "Movie party"}</p>
  <h1>${escapeHtml(named ? path.name : pick.name)}</h1>
  <p class="lede">${escapeHtml(pick.blurb)}</p>
  <ol class="rules">${pick.rules.split("\n").map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ol>
  <form id="start" class="start-form">
    <label>Your name<input name="name" required maxlength="60" autocomplete="given-name" placeholder="Dane" enterkeyhint="go"></label>
    <button class="pill primary big" type="submit">Start a party</button>
    <p class="muted small">Each party gets its own private link to send to the people who are there.</p>
    <p class="err" hidden></p>
  </form>
  ${
    named
      ? `<p class="path-link muted small">This path lives at <a href="${escapeHtml(pathUrl)}">${escapeHtml(pathUrl.replace(/^https?:\/\//, ""))}</a>. Open it any time to start a new party.</p>`
      : path
        ? `<details class="name-path">
    <summary>Name your own guided path</summary>
    <p class="muted small">Get a link with your name on it, like moviebunch.com/gp/danes-movie-nights. Each party started from it still gets its own private link.</p>
    <form id="name-path" class="start-form">
      <label>Path name<input name="pname" required maxlength="60" placeholder="Dane's movie nights" enterkeyhint="go"></label>
      <button class="pill big" type="submit">Make my path</button>
      <p class="err" hidden></p>
    </form>
  </details>`
        : ""
  }
</main>
<script>
document.getElementById("start").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target), err = e.target.querySelector(".err"), btn = e.target.querySelector("button");
  err.hidden = true; btn.disabled = true;
  const res = await fetch("/api/docs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    type: "movie-night", title: "Movie party", name: f.get("name"),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    guided: ${path ? `{ path: ${JSON.stringify(path.slug)} }` : `{ preset: ${JSON.stringify(key)} }`},
  }) });
  const data = await res.json();
  if (!res.ok) { err.textContent = data.error; err.hidden = false; btn.disabled = false; return; }
  location.href = data.host_url;
});
document.getElementById("name-path")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = e.target.querySelector(".err"), btn = e.target.querySelector("button");
  err.hidden = true; btn.disabled = true;
  const res = await fetch("/api/paths", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: new FormData(e.target).get("pname") }) });
  const data = await res.json();
  if (!res.ok) { err.textContent = data.error; err.hidden = false; btn.disabled = false; return; }
  location.href = data.url;
});
</script>`
    : `<main class="start">
  <a class="wordmark" href="/">MovieBunch <span aria-hidden="true">&#x1F37F;</span></a>
  <h1>Start a movie party</h1>
  <p class="lede">Choose how your group picks. Everyone follows along on their own phone, one step at a time.</p>
  <nav class="start-cards" aria-label="Ways to pick">${cards}</nav>
  <p class="muted">Rather just make a board? <a href="/">Plan a movie night</a>. Want your own rules? Make a board and tell your AI how your group picks.</p>
</main>`;
  return shell({
    title: pick ? `${named ? path.name : pick.name} · Start a movie party · MovieBunch` : "Start a movie party · MovieBunch",
    head: `<meta name="description" content="${escapeHtml(pick ? pick.blurb : "Pick a movie with friends, one step at a time, on your phones.")}">`,
    body,
  });
}

export function docPage({ doc, markdown, shareUrl, origin, mode = "board" }) {
  const boot = JSON.stringify({ doc, shareUrl, origin, presets: PRESETS, mode }).replace(/</g, "\\u003c");
  const wizard = mode === "wizard";
  return shell({
    title: wizard ? `${doc.fields.process?.name || "Movie party"} · ${doc.title} · MovieBunch` : `${doc.title} · MovieBunch`,
    bodyClass: wizard ? "wizard" : "",
    head: `<link rel="alternate" type="text/markdown" href="${escapeHtml(shareUrl)}.md">
<meta name="description" content="${escapeHtml(doc.title)}, a shared ${escapeHtml(doc.type)} board on MovieBunch. AI agents: edit via the MCP server at ${escapeHtml(origin)}/mcp">`,
    body: `<main id="app">
  <h1 class="doc-title">${escapeHtml(doc.title)}</h1>
  <pre class="md">${escapeHtml(markdown)}</pre>
</main>
<footer class="foot-page wrap"><div>
  <p>AI agents: read this board as text at <a href="${escapeHtml(shareUrl)}.md">${escapeHtml(shareUrl)}.md</a> and edit it through the MCP server at <code>${escapeHtml(origin)}/mcp</code>.</p>
  <p>Movie data and images from <a href="https://www.themoviedb.org/" rel="noopener">TMDB</a>. ${TMDB_NOTICE}</p>
</div></footer>
<script>window.__MOVIEBUNCH__ = ${boot};</script>
<script type="module" src="/app.js"></script>`,
  });
}

export const LLMS_TXT = `# MovieBunch

> Shared planning boards (movie nights, more coming) that people and their AI agents edit together.

## For AI agents
- MCP server (Streamable HTTP, no sign-in): {origin}/mcp
- Tools: get_document(url), search(url, provider, query), apply_operations(url, operations), create_document(type, your_name)
- Any board link {origin}/<space>/<doc> can be read as markdown at {origin}/<space>/<doc>.md
- Links ending in ?p=<token> are personal: edits made with them are attributed to that person.
`;

// Design notes (Craft design system, information structure from Tufte + Trello):
// - One sentence at the top states the current answer; movie titles are italic, as titles are in prose.
// - Lists are Craft file folders (pale fill, 1px ink outline, tab top-left) holding white tiles.
// - Every person has one crayon color. Date and movie tiles repeat the same row of person markers
//   in the same order (small multiples): filled in their color = yes, dashed and empty = not yet.
// - The What folder leads with the current leader (or the pick), then the other suggestions.
// - Generous gutters on every side; on phones the folders stack and a sticky tab bar jumps between them.
export const APP_CSS = `
:root{
  --paper:#FCF7F4; --white:#FFFFFF; --ink:#151515; --muted:#6B6560; --stone:#ECE9E3; --hairline:#D9D4CC;
  --red:#EE6B3A; --red-deep:#A13732; --teal:#56ABB9; --yellow:#E9C959; --green:#4AA25E; --mauve:#C7A1B6; --orange:#EA9D51;
  --sky:#DBEDF0; --lime:#E5F0D5; --lilac:#E7D8E8; --blush:#EFCAC0; --apricot:#F8D6AE; --butter:#F6E9B7;
  --serif:Fraunces,Georgia,serif; --sans:"Hanken Grotesk",ui-sans-serif,system-ui,sans-serif; --mono:"JetBrains Mono",ui-monospace,monospace;
  --gutter:clamp(24px,5vw,64px); --ease:cubic-bezier(.3,1.3,.5,1);
  --shadow-paper:0 1px 0 rgba(21,21,21,.08),2px 3px 0 rgba(21,21,21,.06);
  --shadow-panel:0 12px 32px -12px rgba(21,21,21,.18);
  --grain:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .05 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
  color-scheme:light;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-padding-top:72px}
body{margin:0;background:var(--paper) var(--grain);color:var(--ink);font:16px/1.55 var(--sans)}
a{color:inherit;text-underline-offset:3px;text-decoration-thickness:1px}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
button,input,select{font:inherit;color:inherit}
button{cursor:pointer}
code,.mono{font-family:var(--mono);font-size:13px;font-weight:500}
code{background:var(--butter);border-radius:999px;padding:1px 8px;overflow-wrap:anywhere}
.muted{color:var(--muted)}
.wrap{max-width:1240px;margin:0 auto;padding-left:var(--gutter);padding-right:var(--gutter)}

/* type */
.wordmark{font-family:var(--serif);font-size:24px;letter-spacing:-.5px;text-decoration:none;white-space:nowrap}
.answer{font-family:var(--serif);font-weight:400;font-size:clamp(30px,5.2vw,56px);line-height:1.04;letter-spacing:-1px;margin:0 0 14px;max-width:18em;text-wrap:balance}
.answer em{font-style:italic}
.stamp{font-family:var(--sans);font-size:11px;font-weight:600;letter-spacing:1.2px;text-transform:uppercase}
.badge{display:inline-block;font-family:var(--mono);font-size:12px;font-weight:500;background:var(--butter);border-radius:999px;padding:2px 10px;white-space:nowrap}
.badge.red{background:var(--red)}
.badge.lime{background:var(--lime);box-shadow:inset 0 0 0 1px rgba(21,21,21,.15)}

/* buttons: pills with a fineliner outline */
.pill{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--ink);border-radius:999px;background:var(--white);padding:8px 16px;font-size:15px;font-weight:600;line-height:1.2;text-decoration:none;white-space:nowrap;transition:transform 160ms var(--ease)}
.pill.small{padding:5px 12px;font-size:13px}
.pill.primary{background:var(--red)}
.pill.on{background:var(--lime)}
.pill:active{transform:translateY(1px)}
.link{background:none;border:0;padding:0;font-size:14px;color:var(--muted);text-decoration:underline;text-underline-offset:3px}
.link:hover{color:var(--ink)}
input,select{background:var(--white);border:1px solid var(--hairline);border-radius:14px;padding:10px 14px;min-width:0;font-size:16px}
input:focus,select:focus{outline:2px solid var(--ink);outline-offset:0;border-color:transparent}

/* header */
.top{padding-top:28px;padding-bottom:8px}
.bar{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:28px}
.bar .right{display:flex;gap:14px;align-items:center}
.live{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--muted)}
.live::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--hairline)}
.live.on::before{background:var(--green)}
.doc-title{font-size:18px;font-weight:600;margin:0 0 8px}
.waiting{color:var(--muted);margin:0 0 18px;max-width:40em}
.legend{display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;font-size:15px}
.legend .p{display:inline-flex;align-items:center;gap:8px}
.drawer .panel{background:var(--white);border-radius:24px;box-shadow:var(--shadow-panel);padding:20px;margin:20px 0 4px;display:grid;gap:14px;max-width:640px}
.drawer label{display:grid;gap:6px;font-size:13px;color:var(--muted)}
.drawer input{width:100%}
.join{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:20px 0 4px;background:var(--white);border-radius:24px;box-shadow:var(--shadow-panel);padding:14px 16px;max-width:640px}

/* person markers: one crayon color per person */
.pm{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;font-size:11px;font-weight:600;line-height:1;flex:none;
  border:1px dashed #B9B3AA;color:#9C958D;background:transparent}
.pm.on{border:1px solid var(--ink);color:var(--ink);background:var(--c)}
.pms{display:flex;gap:4px;flex-wrap:wrap}

/* board of folders */
.tabs{display:none}
.board{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.85fr) minmax(0,1fr);gap:56px 32px;align-items:start;padding-top:56px;padding-bottom:72px}
.board.party{grid-template-columns:minmax(0,760px)!important;justify-content:center}
.wz-invite{border:1px solid var(--ink);border-radius:14px;background:#fff;padding:12px 14px;margin-bottom:22px}
.wz-invite p{margin:0 0 8px}
.wz-invite-row{display:flex;gap:8px;align-items:center}
.wz-invite-row input{flex:1;min-width:0;font-family:"JetBrains Mono",monospace;font-size:13px;padding:10px 12px}
.wz-people li .mono{margin-left:auto}
.wz-p.center{text-align:center}
.stack{display:grid;gap:56px;min-width:0}
.folder{position:relative;border:1px solid var(--ink);background:var(--f) var(--grain);padding:16px;min-width:0;scroll-margin-top:80px}
.folder>.tab{position:absolute;left:-1px;bottom:100%;display:flex;align-items:center;gap:10px;height:32px;padding:0 16px;
  background:var(--f) var(--grain);border:1px solid var(--ink);border-bottom:0;border-radius:10px 10px 0 0;margin:0}
.folder>.tab::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--f)}
.folder>.tab h2{font-size:15px;font-weight:600;margin:0}
.folder>.tab .count{font-family:var(--mono);font-size:12px;color:var(--muted)}
.folder.when{--f:var(--sky)} .folder.what{--f:var(--butter)} .folder.notes{--f:var(--lilac)} .folder.activity{--f:var(--stone)}
.tiles{display:grid;gap:12px}
.tile{background:var(--white);border:1px solid var(--hairline);border-radius:14px;box-shadow:var(--shadow-paper);padding:14px 16px;min-width:0}
.empty{margin:4px 2px;color:var(--muted)}
.add{margin-top:14px}
.add form{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.add form input{flex:1 1 160px}
.section-label{font-size:13px;font-weight:600;color:var(--muted);margin:0 2px 10px}
.section-label+.tiles{margin-bottom:0}

/* nights */
.night .head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px}
.night .when-day{font-size:18px;font-weight:600;line-height:1.25}
.night .when-day .stamp{display:block;color:var(--muted);margin-bottom:2px}
.night .foot{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:12px}
.night.best{background:var(--lime)}
.night.picked{background:var(--apricot);border-color:var(--ink)}

/* the leader */
.leader{display:grid;grid-template-columns:minmax(96px,150px) 1fr;grid-template-rows:auto auto 1fr;column-gap:18px;padding:16px;border-color:var(--ink)}
.leader .poster{grid-row:1/4;width:100%;aspect-ratio:2/3;border-radius:6px;background:var(--stone) center/cover no-repeat;border:1px solid var(--ink)}
.leader .lhead,.leader .ov,.leader .actions{grid-column:2}
.leader .t{font-family:var(--serif);font-size:clamp(26px,3vw,34px);line-height:1.05;letter-spacing:-.5px;margin:6px 0 6px;font-weight:400}
.leader .meta{font-family:var(--mono);font-size:12px;color:var(--muted);margin:0 0 10px}
.leader .ov{margin:0 0 12px;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.leader .votes{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.leader .actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;align-self:start}
.leaders{display:grid;gap:12px;margin-bottom:28px}

/* suggestions */
.sugg{display:grid;grid-template-columns:44px minmax(0,1fr) auto;gap:4px 12px;align-items:start}
.sugg .poster{width:44px;aspect-ratio:2/3;border-radius:4px;background:var(--stone) center/cover no-repeat;grid-row:span 2}
.sugg .open{all:unset;cursor:pointer;min-width:0;display:block}
.sugg .open:focus-visible{outline:2px solid var(--ink);outline-offset:2px;border-radius:4px}
.sugg .t{font-size:16px;font-weight:600;line-height:1.25;display:block}
.sugg .meta{font-family:var(--mono);font-size:12px;color:var(--muted);display:block;margin-top:2px}
.sugg .n{grid-column:3;grid-row:1}
.sugg .foot{grid-column:2/4;display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:8px}
.sugg .detail{grid-column:1/4;margin-top:12px;padding-top:12px;border-top:1px dashed var(--hairline);display:grid;gap:10px}
.sugg .detail p{margin:0}
.sugg.pot .chev{font-family:"JetBrains Mono",monospace;font-size:18px;line-height:1;color:var(--ink);padding:2px 4px}
.sugg.pot .open{min-height:44px}
.tagline{font-family:"Fraunces",serif;font-style:italic;font-size:17px}
.facts{margin:0;display:grid;gap:6px}
.facts div{display:grid;grid-template-columns:96px minmax(0,1fr);gap:12px;font-size:14px;line-height:1.4}
.facts dt{color:var(--muted,#6b6259)}
.facts dd{margin:0}
.ov .actions,.detail .actions{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.leader .ov.full{display:grid;gap:10px;overflow:visible;-webkit-line-clamp:unset}
.leader .ov.full p{margin:0}
.sugg .actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.loading{background-image:linear-gradient(90deg,var(--stone),#F5F2EE,var(--stone))!important;background-size:200% 100%!important;animation:shimmer 1.4s linear infinite}
@keyframes shimmer{to{background-position:-200% 0}}
.search{position:relative}
.search input{width:100%;border-radius:999px;border-color:var(--ink)}
.results{position:absolute;z-index:5;left:0;right:0;top:calc(100% + 8px);background:var(--white);border-radius:24px;box-shadow:var(--shadow-panel);padding:8px;max-height:60vh;overflow:auto}
.result{display:grid;grid-template-columns:34px 1fr;gap:12px;align-items:center;width:100%;text-align:left;background:none;border:0;border-radius:14px;padding:8px}
.result:hover,.result:focus-visible{background:var(--sky)}
.result img{width:34px;aspect-ratio:2/3;object-fit:cover;border-radius:4px;background:var(--stone)}
.result .meta{color:var(--muted);font-size:13px}

/* notes + activity */
.note p{margin:0 0 6px}
.note .by{font-size:13px;color:var(--muted)}
.feed{list-style:none;margin:0;padding:0;display:grid;gap:12px;font-size:14px}
.feed li{display:grid;gap:2px}
.feed .who{font-weight:600}
.feed .stamp{color:var(--muted)}

/* no-JS view + footer */
#app>.doc-title,#app>.md{max-width:46rem;margin-left:auto;margin-right:auto;padding-left:var(--gutter);padding-right:var(--gutter)}
#app>.doc-title{padding-top:32px}
.md{white-space:pre-wrap;font:15px/1.6 var(--sans);color:var(--muted)}
.foot-page{padding-bottom:40px;color:var(--muted);font-size:13px}
.foot-page>div{border-top:1px solid var(--hairline);padding-top:24px}
.foot-page p{margin:4px 0;max-width:60em}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--ink);color:var(--white);padding:10px 18px;border-radius:999px;max-width:calc(100vw - 48px);z-index:10;font-size:14px}

/* landing */
.landing{max-width:720px;margin:0 auto;padding:40px var(--gutter) 80px}
.landing h1{font-family:var(--serif);font-weight:400;font-size:clamp(40px,7vw,72px);line-height:1;letter-spacing:-1.5px;margin:40px 0 20px}
.landing .lede{font-size:18px;color:var(--muted);margin:0 0 36px;max-width:34em}
.create{border:1px solid var(--ink);background:var(--sky) var(--grain);padding:20px;display:grid;gap:14px;max-width:420px;margin:32px 0 48px;position:relative}
.create .tab{position:absolute;left:-1px;bottom:100%;height:32px;display:flex;align-items:center;padding:0 16px;background:var(--sky) var(--grain);border:1px solid var(--ink);border-bottom:0;border-radius:10px 10px 0 0;font-weight:600;font-size:15px}
.create .tab::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--sky)}
.create label{display:grid;gap:6px;font-size:13px;font-weight:600}
.create .err{color:var(--red-deep);margin:0}
.how h2{font-size:20px;font-weight:600;margin:0 0 6px}
.how p{margin:0;color:var(--muted)}


/* guided picks */
.guide{margin-top:28px}
.wrap>.gpanel{margin-top:28px}
.gpanel{background:var(--white);border-radius:24px;box-shadow:var(--shadow-panel);padding:24px;max-width:860px}
.ghead{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}
.gname{font-family:var(--serif);font-weight:400;font-size:clamp(24px,3vw,32px);letter-spacing:-.5px;line-height:1.1;margin:0}
.gacts{display:flex;gap:16px}
.gintro{margin:8px 0 18px;max-width:40em}
.stepper{list-style:none;display:flex;flex-wrap:wrap;gap:8px 20px;margin:16px 0 4px;padding:0;font-size:14px;font-weight:600}
.stepper li{display:flex;align-items:center;gap:8px;color:var(--muted)}
.stepper .dot{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:50%;font-family:var(--mono);font-size:12px;border:1px dashed #B9B3AA}
.stepper .now{color:var(--ink)} .stepper .now .dot{border:1px solid var(--ink);background:var(--butter)}
.stepper .done .dot{border:1px solid var(--ink);background:var(--lime);color:var(--ink)}
.rules{margin:14px 0 4px;padding-left:22px;color:var(--muted);font-size:14px;max-width:44em;display:grid;gap:4px}
.gbody{margin-top:18px}
.glead{font-size:18px;margin:0 0 14px;max-width:36em}
.gprog{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:16px}
.small{font-size:13px}
.ghist{margin-top:20px;border-top:1px dashed var(--hairline);padding-top:12px;font-size:14px}
.ghist summary{cursor:pointer;font-weight:600}
.ghist ul{margin:10px 0 0;padding-left:20px;display:grid;gap:4px;color:var(--muted)}
.gtiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin-bottom:16px}
.gtile{display:flex;flex-direction:column;gap:8px;padding:10px}
.gtile .gt{display:grid;gap:2px}
.gtile .t{font-weight:600;line-height:1.25}
.gtile .meta{font-family:var(--mono);font-size:11px;color:var(--muted)}
.gtile.cut{opacity:.5}.gtile.cut .t{text-decoration:line-through}
.gtile.ranked{border-color:var(--ink);background:var(--butter)}
.gtile .pill{align-self:flex-start}
.gposter{display:block;width:100%;aspect-ratio:2/3;border-radius:6px;background:var(--stone) center/cover no-repeat}
.gposter.big{width:120px;flex:none;border:1px solid var(--ink)}
.gsearch{max-width:420px;margin-bottom:12px}
.gresult{display:flex;gap:18px;align-items:flex-start}
.gwin{font-family:var(--serif);font-size:clamp(26px,3.4vw,36px);line-height:1.1;margin:0 0 6px}
.gresult .pill{margin-top:10px}

/* setup */
.presets{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
.preset{all:unset;box-sizing:border-box;cursor:pointer;display:grid;gap:6px;align-content:start;border:1px solid var(--hairline);border-radius:14px;padding:14px 16px;background:var(--white);box-shadow:var(--shadow-paper)}
.preset:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.preset.on{border-color:var(--ink);background:var(--sky)}
.preset.own{cursor:default;background:var(--paper) var(--grain);border-style:dashed}
.pname{font-weight:600;font-size:16px}
.pblurb{font-size:14px;color:var(--muted);line-height:1.45}
.opt{display:inline-flex;align-items:center;gap:10px;margin-top:14px;font-size:14px;font-weight:600}
.opt input{width:76px}
.gfoot{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:18px}

/* swipe deck */
.deck{position:relative;max-width:340px;margin:0 auto 14px}
.swipe-card{position:relative;background:var(--white);border:1px solid var(--ink);border-radius:14px;overflow:hidden;box-shadow:var(--shadow-panel);touch-action:pan-y;user-select:none;cursor:grab;z-index:1}
.swipe-card.drag{cursor:grabbing}
.swipe-card.ghost{position:absolute;inset:0;transform:rotate(3deg) translateY(6px);z-index:0;box-shadow:none;border-color:var(--hairline);pointer-events:none}
.sposter{display:block;width:100%;aspect-ratio:2/3;max-height:46vh;background:var(--stone) center/cover no-repeat}
.sbody{padding:14px 16px 16px;display:grid;gap:6px}
.sbody .t{font-family:var(--serif);font-weight:400;font-size:26px;line-height:1.1;margin:0}
.sbody .meta{font-family:var(--mono);font-size:12px;color:var(--muted);margin:0}
.sbody .ov{margin:0;font-size:14px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.stamp-yes,.stamp-no{position:absolute;top:18px;padding:4px 12px;border:2px solid;border-radius:8px;font-weight:600;font-size:22px;opacity:0;transition:opacity 120ms}
.stamp-yes{left:16px;color:var(--green);transform:rotate(-12deg);background:#fffd}
.stamp-no{right:16px;color:var(--red-deep);transform:rotate(12deg);background:#fffd}
.swipe-card[data-lean="yes"] .stamp-yes,.swipe-card[data-lean="no"] .stamp-no{opacity:1}
.swipe-actions{display:flex;justify-content:center;align-items:center;gap:18px;margin-bottom:6px}
.pill.big{padding:12px 22px;font-size:16px}
.pill:disabled{opacity:.45;cursor:not-allowed}

/* cut turns */
.turns{display:flex;flex-wrap:wrap;gap:6px;margin:-4px 0 16px}
.turn{font-size:13px;padding:3px 10px;border-radius:999px;border:1px dashed #B9B3AA;color:var(--muted)}
.turn.now{border:1px solid var(--ink);background:var(--butter);color:var(--ink);font-weight:600}

/* veto slip: a paper slip with checkable lines */
.slip{display:grid;gap:6px;max-width:460px;padding:14px;margin-bottom:14px;background:var(--paper) var(--grain);border:1px dashed #B9B3AA;border-radius:4px}
.slip-row{all:unset;box-sizing:border-box;cursor:pointer;display:flex;align-items:center;gap:12px;padding:6px 10px;border-radius:10px;font-family:var(--mono);font-size:14px}
.slip-row:hover{background:var(--white)}
.slip-row:focus-visible{outline:2px solid var(--ink)}
.slip-row.on{background:var(--blush);outline:1px solid var(--ink)}
.slip-row.blank{color:var(--muted)}
.sthumb{width:28px;aspect-ratio:2/3;border-radius:3px;background:var(--stone) center/cover no-repeat;flex:none}


/* start pages (/start, /start/<process>) */
.start{max-width:560px;margin:0 auto;padding:32px var(--gutter) 64px}
.start h1{font-family:var(--serif);font-weight:400;font-size:clamp(38px,8vw,60px);line-height:1.02;letter-spacing:-1px;margin:28px 0 14px}
.start .lede{font-size:18px;color:var(--muted);margin:0 0 20px}
.start-kicker{margin:28px 0 -16px;font-weight:600;font-size:14px}
.start-kicker a{color:var(--muted)}
.start-cards{display:grid;gap:12px;margin:24px 0 28px}
.start-card{display:grid;gap:6px;padding:18px 20px;border:1px solid var(--ink);border-radius:14px;background:var(--sky) var(--grain);text-decoration:none;box-shadow:var(--shadow-paper)}
.start-card:nth-child(2){background-color:var(--apricot)}
.start-card:nth-child(3){background-color:var(--lilac)}
.start-card:focus-visible{outline:2px solid var(--ink);outline-offset:3px}
.start-form{display:grid;gap:14px;max-width:420px;margin-top:24px}
.start-form label{display:grid;gap:6px;font-size:13px;font-weight:600}
.start-form input{font-size:18px;padding:14px 16px}
.name-path{margin-top:40px;max-width:420px;border-top:1px solid var(--ink);padding-top:18px}
.name-path summary{cursor:pointer;font-weight:600;min-height:48px;display:flex;align-items:center}
.name-path .start-form{margin-top:8px}
.path-link{margin-top:28px;max-width:420px}
.start-form .err{color:var(--red-deep);margin:0}
.cta-row{display:flex;flex-wrap:wrap;gap:12px 16px;align-items:center;margin:0 0 32px}

/* phone wizard (/g/<board>/<step>) */
body.wizard{min-height:100dvh}
.wz{display:flex;flex-direction:column;min-height:100dvh;max-width:520px;margin:0 auto;padding:0 20px}
.wz-top{display:flex;justify-content:space-between;align-items:center;padding:16px 0 10px}
.wz-top .wordmark{font-size:21px}
.wz-top .live{font-size:0;gap:0}
.wz-prog{margin:4px 0 18px}
.wz-bar-track{height:6px;border-radius:999px;background:var(--stone);overflow:hidden;box-shadow:inset 0 0 0 1px rgba(21,21,21,.12)}
.wz-bar-track i{display:block;height:100%;background:var(--ink);border-radius:999px;transition:width 300ms var(--ease)}
.wz-steplabel{font-family:var(--mono);font-size:12px;color:var(--muted);margin:8px 0 0}
.wz-main{flex:1;padding-bottom:20px}
.wz-kicker{font-size:14px;font-weight:600;color:var(--muted);margin:6px 0 6px}
.wz-h{font-family:var(--serif);font-weight:400;font-size:clamp(28px,8vw,38px);line-height:1.08;letter-spacing:-.5px;margin:2px 0 10px;text-wrap:balance}
.wz-h.big{font-size:clamp(34px,10vw,48px)}
.wz-p{font-size:17px;margin:0 0 18px}
.wz-sub{font-size:13px;font-weight:600;color:var(--muted);margin:22px 0 8px}
.wz-form{display:grid;gap:8px;margin:8px 0 4px}
.wz-form label{font-size:13px;font-weight:600}
.wz-form input{font-size:20px;padding:14px 16px;border-color:var(--ink)}
.wz-people{list-style:none;margin:0 0 18px;padding:0;display:grid;gap:10px;font-size:18px}
.wz-people li{display:flex;align-items:center;gap:12px}
.wz-people .pm{width:34px;height:34px;font-size:14px}
.wz-share{background:var(--white);border-radius:18px;box-shadow:var(--shadow-panel);padding:16px;margin:6px 0 4px}
.wz-share p{margin:0 0 10px}
.wz-share input{width:100%;font-family:var(--mono);font-size:13px}
.wz-share-actions{display:flex;gap:8px;margin-top:10px}
.wz-rules{margin-top:20px;font-size:14px}
.wz-rules summary{cursor:pointer;font-weight:600;padding:6px 0}
.wz-rules ol,.wz-rules ul{color:var(--muted);padding-left:20px;display:grid;gap:4px;margin:6px 0 0}
.wz-list{display:grid;gap:8px}
.wz-row{box-sizing:border-box;display:flex;align-items:center;gap:12px;width:100%;min-height:64px;padding:10px 12px;background:var(--white);border:1px solid var(--hairline);border-radius:14px;box-shadow:var(--shadow-paper);text-align:left;font:inherit;color:inherit}
button.wz-row{cursor:pointer}
button.wz-row:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.wz-row.on{border-color:var(--ink);background:var(--butter)}
.wz-row[data-slip].on{background:var(--blush)}
.wz-row[data-wz-pick].on{background:var(--blush)}
.wz-row[data-runoff].on{background:var(--lime)}
.wz-row.cut{opacity:.5}.wz-row.cut .t{text-decoration:line-through}
.wz-row.blank{border-style:dashed;background:var(--paper)}
.wz-thumb{width:40px;aspect-ratio:2/3;border-radius:4px;background:var(--stone) center/cover no-repeat;flex:none}
.wz-rt{flex:1;display:grid;gap:2px;min-width:0}
.wz-rt .t{font-weight:600;font-size:17px;line-height:1.25}
.wz-rt .meta{font-family:var(--mono);font-size:12px;color:var(--muted)}
.wz-actions{position:sticky;bottom:0;z-index:5;display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:center;
  padding:16px 0 calc(16px + env(safe-area-inset-bottom));background:linear-gradient(rgba(252,247,244,0),var(--paper) 16px)}
.wz-actions .pill.big{flex:1 1 200px;justify-content:center;min-height:54px;font-size:17px}
.wz-note{margin:0;flex:1;text-align:center;color:var(--muted)}
.wz-round{width:68px;height:68px;border-radius:50%;border:1px solid var(--ink);background:var(--white);font-size:28px;line-height:1;box-shadow:var(--shadow-paper)}
.wz-round.yes{background:var(--red)}
.wz-round:active{transform:scale(.96)}
.wz-deck{max-width:100%}
.wz-deck .sposter{max-height:50vh}
.wz-wait{text-align:center;padding-top:28px}
.wz-pop{display:block;font-size:64px;line-height:1;margin-bottom:12px}
.wz-markers{display:flex;justify-content:center;margin-top:4px}
.wz-result{text-align:center;padding-top:4px}
.wz-hero{display:block;width:min(62vw,240px);aspect-ratio:2/3;margin:6px auto 18px;border-radius:12px;border:1px solid var(--ink);background:var(--stone) center/cover no-repeat;box-shadow:var(--shadow-panel)}
@media (prefers-reduced-motion:no-preference){.wz-hero{animation:reveal 600ms var(--ease) both}}
@keyframes reveal{from{opacity:0;transform:scale(.9) rotate(-2deg)}to{opacity:1;transform:none}}
.wizard .search input{font-size:18px;padding:14px 18px}
.wizard .results{position:static;box-shadow:none;border:1px solid var(--hairline);margin-top:8px;max-height:none;border-radius:18px}
.wizard .foot-page{max-width:520px;margin:0 auto;padding:16px 20px 28px;font-size:11px;border:0}
.wizard .foot-page>div{border:0;padding:0}

@media (hover:hover) and (prefers-reduced-motion:no-preference){
  .tile{transition:transform 300ms var(--ease)}
  .sugg:hover,.night:hover{transform:rotate(-.6deg)}
}
@media (max-width:1100px){
  .board{grid-template-columns:minmax(0,1fr) minmax(0,1.6fr)}
  .stack{grid-column:1/-1;grid-template-columns:1fr 1fr;gap:32px}
}
@media (max-width:760px){
  .tabs{display:flex;gap:8px;position:sticky;top:0;z-index:6;background:var(--paper);padding-top:10px;padding-bottom:10px;overflow-x:auto;border-bottom:1px solid var(--hairline)}
  .tabs a{flex:none}
  .board{display:grid;grid-template-columns:1fr;gap:64px;padding-top:56px}
  .stack{grid-column:auto;grid-template-columns:1fr;gap:64px}
  .leader{grid-template-columns:88px 1fr;grid-template-rows:auto;column-gap:14px}
  .leader .poster{grid-row:1}
  .leader .ov,.leader .actions{grid-column:1/-1}
  .leader .ov{margin-top:14px}
  .leader .t{font-size:26px}
  .gpanel{padding:18px;border-radius:20px}
  .gtiles{grid-template-columns:1fr;gap:8px}
  .gtile{flex-direction:row;align-items:center;gap:12px}
  .gtile .gposter{width:46px;flex:none}
  .gtile .gt{flex:1;min-width:0}
  .gtile .pill{align-self:center}
  .gresult{flex-direction:column}
  .bar{margin-bottom:20px;flex-wrap:nowrap}
  .wordmark{font-size:21px;white-space:nowrap}
  .live{font-size:0;gap:0}
}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
`;

export const APP_JS = `(${clientMain.toString()})();\n`;
