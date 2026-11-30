// Web UI: server-rendered shells + a small vanilla JS client. The page body starts as the
// document's markdown (so link fetchers and agents can read it), then the client renders the
// live view and keeps it in sync over a WebSocket.

import { escapeHtml } from "./util.js";
import { clientMain } from "./client.js";

const TMDB_NOTICE = "This product uses the TMDB API but is not endorsed or certified by TMDB.";

function shell({ title, head = "", body }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/app.css">
${head}
</head>
<body>
${body}
</body>
</html>`;
}


export function landingPage(types, origin = "https://asbard.com") {
  const options = types.map((t) => `<option value="${t.type}">${escapeHtml(t.label)}</option>`).join("");
  return shell({
    title: "asbard: plan things together, with your AI",
    head: `<meta name="description" content="Shared planning boards that you, your friends and your AI agents edit together.">`,
    body: `<main class="landing">
  <a class="brand" href="/">asbard</a>
  <h1>Plan movie night with your friends. Tell your AI what you want, and it updates the board.</h1>
  <p class="lede">“I can do Wednesday or Thursday, and my top five are Heat, Inception, The Matrix, The Prestige and Arrival.”
  Say that to Claude or ChatGPT with your board link, and your dates and picks appear for everyone, posters and trailers included.</p>
  <form id="create" class="create">
    <label>Planning
      <select name="type">${options}</select>
    </label>
    <label>Title
      <input name="title" placeholder="Friday movie night" maxlength="120">
    </label>
    <label>Your name
      <input name="name" placeholder="Dane" required maxlength="60" autocomplete="given-name">
    </label>
    <button type="submit">Create board</button>
    <p class="err" hidden></p>
  </form>
  <section class="how">
    <h2>With an AI agent</h2>
    <p>Add <code>${escapeHtml(origin)}/mcp</code> as a custom connector in Claude (or an MCP app in ChatGPT), then paste your personal board link into the chat and say what you want.</p>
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

export function docPage({ doc, markdown, shareUrl, origin }) {
  const boot = JSON.stringify({ doc, shareUrl, origin }).replace(/</g, "\\u003c");
  return shell({
    title: `${doc.title} · asbard`,
    head: `<link rel="alternate" type="text/markdown" href="${escapeHtml(shareUrl)}.md">
<meta name="description" content="${escapeHtml(doc.title)}, a shared ${escapeHtml(doc.type)} board on asbard. AI agents: edit via the MCP server at ${escapeHtml(origin)}/mcp">`,
    body: `<main id="app">
  <h1 class="doc-title">${escapeHtml(doc.title)}</h1>
  <pre class="md">${escapeHtml(markdown)}</pre>
</main>
<footer class="foot">
  <p>AI agents: read this board as text at <a href="${escapeHtml(shareUrl)}.md">${escapeHtml(shareUrl)}.md</a> and edit it through the MCP server at <code>${escapeHtml(origin)}/mcp</code>.</p>
  <p>Movie data and images from <a href="https://www.themoviedb.org/" rel="noopener">TMDB</a>. ${TMDB_NOTICE}</p>
</footer>
<script>window.__ASBARD__ = ${boot};</script>
<script type="module" src="/app.js"></script>`,
  });
}

export const LLMS_TXT = `# asbard

> Shared planning boards (movie nights, more coming) that people and their AI agents edit together.

## For AI agents
- MCP server (Streamable HTTP, no sign-in): {origin}/mcp
- Tools: get_document(url), search(url, provider, query), apply_operations(url, operations), create_document(type, your_name)
- Any board link {origin}/<space>/<doc> can be read as markdown at {origin}/<space>/<doc>.md
- Links ending in ?p=<token> are personal: edits made with them are attributed to that person.
`;

// Design notes (Tufte + Trello):
// - One sentence at the top states the current answer in words and numbers.
// - Every date and movie card repeats the same row of person markers in the same order
//   (small multiples): filled = can come / voted, hollow = not yet.
// - Red is data ink only: the leading date and movie, and the final pick.
// - Lists sit side by side like a Trello board; on phones they swipe sideways.
export const APP_CSS = `
:root{
  --paper:#FCFCFA; --card:#FFFFFF; --ink:#232323; --ink2:#6B6A64; --ink3:#A3A29B;
  --hair:#E3E1DA; --well:#F3F2EE; --red:#A3121B; --focus:#1D5FBF;
  --serif:"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif;
  color-scheme:light;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.5 var(--serif);font-variant-numeric:oldstyle-nums}
a{color:inherit;text-decoration-thickness:1px;text-underline-offset:2px}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:2px}
button,input,select{font:inherit;color:inherit}
button{cursor:pointer}
code{font-family:var(--serif);font-size:.92em;background:var(--well);padding:1px 5px;border-radius:2px}
.sc{font-variant:small-caps;letter-spacing:.04em;text-transform:lowercase}
.num{font-variant-numeric:lining-nums tabular-nums}
.muted{color:var(--ink2)}

/* landing */
.landing{max-width:40rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}
.brand{font-variant:small-caps;text-transform:lowercase;letter-spacing:.08em;text-decoration:none;color:var(--ink2);font-size:1.05rem}
.landing h1{font-weight:400;font-size:clamp(1.6rem,4.2vw,2.35rem);line-height:1.2;margin:1.25rem 0 1rem;letter-spacing:-.005em}
.lede{color:var(--ink2);font-size:1.06rem;margin:0 0 2rem}
.create{display:grid;gap:.9rem;max-width:22rem;margin:0 0 2.5rem}
.create label{display:grid;gap:.25rem;font-size:.9rem;color:var(--ink2)}
.how h2{font-weight:400;font-variant:small-caps;text-transform:lowercase;letter-spacing:.04em;font-size:1.1rem;margin:0 0 .25rem;color:var(--ink2)}
.how p{margin:0;max-width:34rem}

input,select{background:var(--card);border:1px solid var(--hair);border-radius:3px;padding:.5rem .6rem;min-width:0}
input:focus,select:focus{outline:2px solid var(--focus);outline-offset:0;border-color:transparent}
.btn,.create button{background:var(--ink);color:var(--paper);border:0;border-radius:3px;padding:.5rem .9rem}
.quiet{background:none;border:0;padding:.15rem .25rem;color:var(--ink2);text-decoration:underline;text-decoration-color:var(--ink3);text-underline-offset:3px}
.quiet:hover{color:var(--ink)}
.err{color:var(--red);margin:0}

/* board header */
.top{max-width:76rem;margin:0 auto;padding:1.25rem 1.25rem .5rem}
.bar{display:flex;align-items:baseline;gap:1rem;flex-wrap:wrap;justify-content:space-between}
.doc-title{font-weight:400;font-size:1.05rem;margin:0;color:var(--ink2)}
.doc-title b{font-weight:400;color:var(--ink)}
.answer{font-size:clamp(1.45rem,3.6vw,2.2rem);line-height:1.22;font-weight:400;margin:.6rem 0 .35rem;max-width:46rem;letter-spacing:-.005em}
.waiting{color:var(--ink2);margin:0 0 .9rem;max-width:46rem}
.legend{display:flex;flex-wrap:wrap;gap:.35rem 1rem;align-items:center;font-size:.92rem}
.legend span.p{display:inline-flex;align-items:center;gap:.35rem}
.legend .me{text-decoration:underline;text-decoration-color:var(--ink3);text-underline-offset:3px}
.tools{display:flex;gap:.25rem 1rem;flex-wrap:wrap;align-items:baseline;font-size:.92rem}
.live{color:var(--ink3);font-size:.85rem}
.live.on{color:var(--ink2)}
.drawer{max-width:76rem;margin:0 auto;padding:0 1.25rem}
.drawer .panel{background:var(--card);border:1px solid var(--hair);border-radius:3px;padding:.9rem 1rem;margin:.25rem 0 .75rem;display:grid;gap:.6rem;max-width:46rem}
.drawer label{display:grid;gap:.2rem;font-size:.88rem;color:var(--ink2)}
.drawer input{width:100%}
.join{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;margin:.25rem 0 .75rem}

/* person markers (the shared visual vocabulary) */
.pm{display:inline-grid;place-items:center;width:1.35rem;height:1.35rem;border-radius:50%;font-size:.7rem;line-height:1;
  font-variant-numeric:lining-nums;border:1px solid var(--ink3);color:var(--ink3);background:var(--card);flex:none}
.pm.on{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.pms{display:flex;gap:.2rem;flex-wrap:wrap}

/* board */
.nav{display:none}
.board{max-width:76rem;margin:0 auto;padding:.5rem 1.25rem 3rem;display:grid;grid-template-columns:minmax(13rem,1fr) minmax(19rem,1.7fr) minmax(13rem,1fr) minmax(12rem,.9fr);gap:1.5rem;align-items:start}
.list{min-width:0}
.list>h2{font-weight:400;font-variant:small-caps;text-transform:lowercase;letter-spacing:.05em;font-size:1.05rem;margin:0 0 .5rem;color:var(--ink2);
  display:flex;justify-content:space-between;border-top:1px solid var(--ink);padding-top:.35rem}
.list>h2 .num{color:var(--ink3)}
.cards{display:grid;gap:.5rem}
.card{background:var(--card);border-radius:3px;box-shadow:0 1px 0 rgba(35,35,35,.22);padding:.6rem .7rem;position:relative}
.card.lead::before,.card.picked::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--red);border-radius:3px 0 0 3px}
.empty{color:var(--ink2);font-size:.95rem;margin:.1rem 0 .4rem}
.add{margin-top:.4rem}
.add form{display:flex;gap:.4rem;flex-wrap:wrap}
.add input{flex:1}

/* date cards */
.date .d{display:flex;justify-content:space-between;align-items:baseline;gap:.5rem}
.date .day{font-size:1.06rem}
.date .count{font-size:.95rem;color:var(--ink2)}
.date .count b{font-weight:400;color:var(--ink)}
.date.lead .count b,.date.picked .count b{color:var(--red)}
.date .row{display:flex;justify-content:space-between;align-items:center;gap:.5rem;margin-top:.35rem}
.date .row.small{font-size:.86rem;margin-top:.15rem;align-items:baseline}
.tag{color:var(--red);font-size:.88rem}

/* movie cards */
.movie{display:grid;grid-template-columns:auto 3rem 1fr auto;gap:.15rem .6rem;align-items:start}
.movie .rank{color:var(--ink3);font-size:.9rem;width:1ch;text-align:right;padding-top:.1rem}
.movie .poster{width:3rem;aspect-ratio:2/3;background:var(--well) center/cover no-repeat;border-radius:2px;grid-row:span 2}
.movie .poster.loading{background:linear-gradient(90deg,var(--well),#E9E8E3,var(--well));background-size:200% 100%;animation:shimmer 1.4s linear infinite}
@keyframes shimmer{to{background-position:-200% 0}}
.movie .open{all:unset;cursor:pointer;display:block;min-width:0}
.movie .open:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.movie .title{font-size:1.06rem;line-height:1.25}
.movie .meta{display:block;color:var(--ink2);font-size:.85rem;line-height:1.35}
.movie .count{font-size:1.15rem;line-height:1.1;text-align:right;color:var(--ink)}
.movie .count small{display:block;font-size:.72rem;color:var(--ink3)}
.movie.lead .count,.movie.picked .count{color:var(--red)}
.movie .mfoot{grid-column:3/5;display:flex;justify-content:space-between;align-items:center;gap:.5rem;margin-top:.25rem}
.movie .detail{grid-column:2/5;font-size:.93rem;margin-top:.35rem;display:grid;gap:.4rem}
.movie .detail p{margin:0;max-width:36rem}
.movie .actions{display:flex;gap:.25rem .9rem;flex-wrap:wrap;font-size:.9rem}
.toggle{border:1px solid var(--hair);background:var(--card);border-radius:3px;padding:.1rem .55rem;font-size:.86rem;color:var(--ink2);white-space:nowrap}
.toggle:hover{border-color:var(--ink3);color:var(--ink)}
.toggle.on{border-color:var(--ink3);color:var(--ink)}
.search{position:relative}
.results{position:absolute;z-index:5;left:0;right:0;top:calc(100% + 4px);background:var(--card);border-radius:3px;box-shadow:0 1px 0 rgba(35,35,35,.22),0 8px 24px rgba(35,35,35,.08);overflow:hidden}
.result{display:grid;grid-template-columns:2rem 1fr;gap:.6rem;align-items:center;width:100%;text-align:left;background:none;border:0;padding:.45rem .6rem}
.result:hover,.result:focus-visible{background:var(--well)}
.result img{width:2rem;aspect-ratio:2/3;object-fit:cover;border-radius:2px;background:var(--well)}
.result .meta{color:var(--ink2);font-size:.82rem}

/* notes + activity */
.note p{margin:0}
.note .by{color:var(--ink2);font-size:.85rem}
.activity{list-style:none;margin:0;padding:0;display:grid;gap:.45rem;font-size:.88rem;color:var(--ink2)}
.activity b{font-weight:400;color:var(--ink)}
.activity time{color:var(--ink3)}

.md{white-space:pre-wrap;font:inherit;color:var(--ink2);max-width:46rem;padding:0 1.25rem}
#app>.doc-title{max-width:46rem;padding:1.25rem 1.25rem 0}
.foot{max-width:76rem;margin:0 auto;padding:1.5rem 1.25rem 2.5rem;color:var(--ink2);font-size:.82rem;border-top:1px solid var(--hair)}
.foot p{margin:.2rem 0;max-width:52rem}
.toast{position:fixed;left:50%;bottom:1rem;transform:translateX(-50%);background:var(--ink);color:var(--paper);padding:.6rem .9rem;border-radius:3px;max-width:92vw;z-index:10}

@media (max-width:1000px){
  .board{grid-template-columns:minmax(13rem,1fr) minmax(19rem,1.7fr)}
}
@media (max-width:760px){
  .nav{display:flex;gap:1.1rem;max-width:76rem;margin:0 auto;padding:.25rem 1.25rem .25rem;position:sticky;top:0;background:var(--paper);z-index:4;overflow-x:auto}
  .nav a{text-decoration:none;color:var(--ink2);font-variant:small-caps;text-transform:lowercase;letter-spacing:.05em;padding:.35rem 0;white-space:nowrap}
  .nav a.cur{color:var(--ink);box-shadow:inset 0 -1px 0 var(--ink)}
  .board{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;gap:1rem;padding:.5rem 1.25rem 2rem;scroll-padding:0 1.25rem}
  .list{flex:0 0 86%;scroll-snap-align:start;position:relative}
  .list>h2{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
  .list{border-top:1px solid var(--ink);padding-top:.6rem}
}
@media (prefers-reduced-motion:reduce){*{animation:none!important;scroll-behavior:auto!important}}
`;

export const APP_JS = `(${clientMain.toString()})();\n`;
