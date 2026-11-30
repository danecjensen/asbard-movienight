// Web UI: server-rendered shells + a small vanilla JS client. The page body starts as the
// document's markdown (so link fetchers and agents can read it), then the client renders the
// live view and keeps it in sync over a WebSocket.

import { escapeHtml } from "./util.js";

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
    title: "asbard — plan things together, with your AI",
    head: `<meta name="description" content="Collaborative documents that you, your friends and your AI agents edit together.">`,
    body: `<main class="wrap landing">
  <p class="brand">asbard</p>
  <h1>Plan things together.<br><span>Let your AI do the typing.</span></h1>
  <p class="lede">Start a doc, send the link to friends, and tell Claude or ChatGPT things like
  “I can do Wednesday or Thursday, and here are my top five movies.” It updates the doc for you.</p>
  <form id="create" class="card create">
    <label>What are you planning?
      <select name="type">${options}</select>
    </label>
    <label>Title
      <input name="title" placeholder="Friday movie night" maxlength="120">
    </label>
    <label>Your name
      <input name="name" placeholder="Dane" required maxlength="60">
    </label>
    <button type="submit">Create</button>
    <p class="err" hidden></p>
  </form>
  <section class="how">
    <h2>Using an AI agent</h2>
    <ol>
      <li>Add <code>${escapeHtml(origin)}/mcp</code> as a custom connector in Claude (or an MCP app in ChatGPT).</li>
      <li>Paste your personal doc link into the chat.</li>
      <li>Say what you want. The agent reads the doc, looks things up, and makes the edits.</li>
    </ol>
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
<meta name="description" content="${escapeHtml(doc.title)} — a collaborative ${escapeHtml(doc.type)} on asbard. AI agents: edit via the MCP server at ${escapeHtml(origin)}/mcp">`,
    body: `<main id="app" class="wrap">
  <h1>${escapeHtml(doc.title)}</h1>
  <pre class="md">${escapeHtml(markdown)}</pre>
</main>
<footer class="wrap foot">
  <p>AI agents: read this doc as text at <a href="${escapeHtml(shareUrl)}.md">${escapeHtml(shareUrl)}.md</a> and edit it through the MCP server at <code>${escapeHtml(origin)}/mcp</code>.</p>
  <p class="tmdb">Movie data and images from <a href="https://www.themoviedb.org/" rel="noopener">TMDB</a>. ${TMDB_NOTICE}</p>
</footer>
<script>window.__ASBARD__ = ${boot};</script>
<script type="module" src="/app.js"></script>`,
  });
}

export const LLMS_TXT = `# asbard

> Collaborative documents (movie nights, more coming) that people and their AI agents edit together.

## For AI agents
- MCP server (Streamable HTTP, no sign-in): {origin}/mcp
- Tools: get_document(url), search(url, provider, query), apply_operations(url, operations), create_document(type, your_name)
- Any document link {origin}/<space>/<doc> can be read as markdown at {origin}/<space>/<doc>.md
- Links ending in ?p=<token> are personal: edits made with them are attributed to that person.
`;

export const APP_CSS = `
:root{--bg:#101014;--panel:#18181f;--line:#2a2a35;--ink:#ecebf3;--mute:#9a98ab;--accent:#ffb547;--good:#5ad19a;--bad:#ff6b6b;--r:14px;
font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(1200px 600px at 20% -10%,#2a1f3d 0,transparent 60%),var(--bg);color:var(--ink);line-height:1.45}
a{color:var(--accent)}code{background:#23232d;padding:2px 6px;border-radius:6px;font-size:.9em}
.wrap{max-width:980px;margin:0 auto;padding:20px}
h1{font-size:clamp(1.7rem,4vw,2.6rem);line-height:1.1;margin:.2em 0 .4em;letter-spacing:-.02em}
h2{font-size:1.05rem;text-transform:uppercase;letter-spacing:.08em;color:var(--mute);margin:28px 0 10px}
.brand{font-weight:800;letter-spacing:.2em;text-transform:uppercase;color:var(--accent);margin:0}
.landing h1 span{color:var(--mute)}.lede{color:var(--mute);max-width:620px;font-size:1.08rem}
.card{background:var(--panel);border:1px solid var(--line);border-radius:var(--r);padding:16px}
.create{display:grid;gap:12px;max-width:420px;margin:24px 0}
label{display:grid;gap:6px;font-size:.9rem;color:var(--mute)}
input,select,textarea{background:#0f0f14;border:1px solid var(--line);color:var(--ink);border-radius:10px;padding:10px 12px;font:inherit}
input:focus,select:focus,textarea:focus{outline:2px solid var(--accent);outline-offset:0;border-color:transparent}
button{background:var(--accent);color:#1b1206;border:0;border-radius:10px;padding:10px 14px;font:inherit;font-weight:700;cursor:pointer}
button.ghost{background:transparent;color:var(--ink);border:1px solid var(--line);font-weight:500}
button.on{background:var(--good);color:#06160e}button:disabled{opacity:.5;cursor:default}
.err{color:var(--bad)}.muted{color:var(--mute)}.small{font-size:.85rem}
.md{white-space:pre-wrap;font:inherit;color:var(--mute)}
.top{display:flex;flex-wrap:wrap;gap:12px;align-items:end;justify-content:space-between}
.people{display:flex;flex-wrap:wrap;gap:6px}.chip{background:#23232d;border:1px solid var(--line);border-radius:999px;padding:3px 10px;font-size:.85rem}
.chip.me{border-color:var(--accent);color:var(--accent)}
.banner{background:linear-gradient(90deg,#3a2a0e,#2a1f3d);border:1px solid #5b4416;border-radius:var(--r);padding:14px 16px;margin:12px 0;font-size:1.1rem}
.join{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:12px 0}
.dates{display:grid;gap:8px}
.date{display:grid;grid-template-columns:1fr auto;gap:10px;align-items:center;padding:12px 14px}
.date.best{border-color:var(--good)}.date .who{color:var(--mute);font-size:.85rem}
.bar{height:6px;background:#23232d;border-radius:4px;overflow:hidden;margin-top:6px}.bar i{display:block;height:100%;background:var(--good)}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}
.search{position:relative;max-width:520px}
.results{position:absolute;z-index:5;left:0;right:0;top:calc(100% + 4px);background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.result{display:flex;gap:10px;align-items:center;padding:8px 10px;cursor:pointer;width:100%;background:none;color:var(--ink);border-radius:0;font-weight:400;text-align:left}
.result:hover,.result:focus{background:#23232d}.result img{width:34px;height:51px;object-fit:cover;border-radius:4px;background:#23232d}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:14px;margin-top:14px}
.movie{padding:0;overflow:hidden;display:flex;flex-direction:column}
.movie .poster{aspect-ratio:2/3;background:#23232d center/cover no-repeat;position:relative}
.movie .poster.loading{background:linear-gradient(100deg,#23232d 30%,#2e2e3a 50%,#23232d 70%);background-size:300% 100%;animation:sh 1.2s infinite}
@keyframes sh{to{background-position:-150% 0}}
.movie .rank{position:absolute;top:8px;left:8px;background:#000c;border-radius:999px;padding:2px 9px;font-weight:800;font-size:.85rem}
.movie .body{padding:12px;display:grid;gap:6px;flex:1}
.movie h3{margin:0;font-size:1.02rem;line-height:1.2}.movie .meta{color:var(--mute);font-size:.8rem}
.movie .ov{color:var(--mute);font-size:.85rem;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.movie .actions{display:flex;gap:6px;flex-wrap:wrap;padding:0 12px 12px}
.movie .actions button,.movie .actions a{padding:7px 10px;font-size:.85rem}
.movie.picked{outline:2px solid var(--accent)}
a.btn{display:inline-block;border:1px solid var(--line);border-radius:10px;color:var(--ink);text-decoration:none}
.notes,.activity{display:grid;gap:6px;padding:0;list-style:none;margin:0}
.activity li{font-size:.88rem;color:var(--mute)}.activity b{color:var(--ink);font-weight:600}
.agent{color:var(--accent)}
.share{display:grid;gap:10px}.share input{width:100%}
.toast{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);background:#3a1414;border:1px solid var(--bad);padding:10px 14px;border-radius:10px;max-width:90vw}
.live{font-size:.75rem;color:var(--mute)}.live.on::before{content:"● ";color:var(--good)}
.foot{color:var(--mute);font-size:.8rem}.tmdb img{vertical-align:middle;margin-right:4px}
`;

export const APP_JS = `
const boot = window.__ASBARD__;
const path = location.pathname.replace(/\\/$/, "");
const tokenKey = "asbard:" + path;
let token = new URLSearchParams(location.search).get("p");
if (token) localStorage.setItem(tokenKey, token);
else if ((token = localStorage.getItem(tokenKey))) history.replaceState(null, "", path + "?p=" + token);

let doc = boot.doc;
let live = false;
const app = document.getElementById("app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const wk = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const ago = (iso) => { const s = (Date.now() - new Date(iso)) / 1000; if (s < 60) return "just now"; if (s < 3600) return Math.floor(s / 60) + "m ago"; if (s < 86400) return Math.floor(s / 3600) + "h ago"; return Math.floor(s / 86400) + "d ago"; };

async function send(ops) {
  const res = await fetch("/api/d" + path + "/ops", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ops, p: token }) });
  const data = await res.json();
  if (!res.ok || data.error) { toast(data.error || "Something went wrong"); return null; }
  if (data.joined) {
    token = data.joined.token;
    localStorage.setItem(tokenKey, token);
    history.replaceState(null, "", path + "?p=" + token);
    connect(true);
  }
  doc = data.document; render();
  return data;
}

function toast(msg) {
  const t = document.createElement("div"); t.className = "toast"; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 4000);
}

let ws, retry = 0, pinger;
function connect(force) {
  if (ws && force) { ws.onclose = null; ws.close(); }
  const u = location.origin.replace(/^http/, "ws") + path + "/ws" + (token ? "?p=" + encodeURIComponent(token) : "");
  ws = new WebSocket(u);
  ws.onopen = () => { live = true; retry = 0; render(); clearInterval(pinger); pinger = setInterval(() => ws.readyState === 1 && ws.send("ping"), 30000); };
  ws.onmessage = (e) => { if (e.data === "pong") return; const m = JSON.parse(e.data); if (m.type === "doc" && m.doc.version >= doc.version) { doc = m.doc; render(); } };
  ws.onclose = () => { live = false; render(); setTimeout(() => connect(), Math.min(15000, 1000 * 2 ** retry++)); };
}

function render() {
  const f = doc.fields, v = doc.view, me = doc.you?.participant_id;
  const name = (pid) => doc.participants.find((p) => p.id === pid)?.name || "someone";
  const decided = f.decision && (f.decision.date || f.decision.nomination_id);
  const picked = f.nominations.find((n) => n.id === f.decision?.nomination_id);
  const focus = document.activeElement?.id;
  const searchVal = document.getElementById("q")?.value || "";

  app.innerHTML = \`
  <div class="top">
    <div>
      <p class="brand"><a href="/" style="color:inherit;text-decoration:none">asbard</a> · movie night</p>
      <h1>\${esc(doc.title)}</h1>
      <div class="people">\${doc.participants.map((p) => \`<span class="chip \${p.id === me ? "me" : ""}">\${esc(p.name)}\${p.id === me ? " (you)" : ""}</span>\`).join("") || '<span class="muted small">No one yet</span>'}</div>
    </div>
    <span class="live \${live ? "on" : ""}">\${live ? "live" : "connecting…"}</span>
  </div>

  \${decided ? \`<div class="banner">🍿 \${f.decision.date ? "<b>" + wk(f.decision.date) + "</b>" : "Date TBD"} — \${picked ? "<b>" + esc(picked.movie.title) + "</b>" : "movie TBD"}</div>\` : ""}

  \${me ? "" : \`<form class="join card" id="join"><span>Join to add your dates and picks:</span><input name="name" placeholder="Your name" required maxlength="60"><button>Join</button></form>\`}

  <h2>When</h2>
  <div class="dates">
    \${v.best_dates.map((d, i) => {
      const opt = f.date_options.find((o) => o.date === d.date);
      const mine = me && opt.available.includes(me);
      const pct = doc.participants.length ? Math.round(100 * d.available / doc.participants.length) : 0;
      return \`<div class="card date \${i === 0 && d.available ? "best" : ""}">
        <div><b>\${wk(d.date)}</b> <span class="muted small">\${d.available}/\${doc.participants.length} \${d.everyone ? "· everyone!" : ""}</span>
          <div class="who">\${esc(d.who.join(", ")) || "no one yet"}</div>
          <div class="bar"><i style="width:\${pct}%"></i></div></div>
        <div class="row" style="margin:0">
          \${me ? \`<button class="\${mine ? "on" : "ghost"}" data-avail="\${d.date}">\${mine ? "I'm in ✓" : "I can"}</button>\` : ""}
          \${me ? \`<button class="ghost" data-pickdate="\${d.date}" title="Lock in this date">Pick</button>\` : ""}
        </div>
      </div>\`;
    }).join("") || '<p class="muted">No dates yet.</p>'}
  </div>
  \${me ? \`<form class="row" id="adddate"><input type="date" name="date" required><button class="ghost">Add date</button></form>\` : ""}

  <h2>What</h2>
  \${me ? \`<div class="search"><input id="q" placeholder="Search a movie to nominate…" autocomplete="off" value="\${esc(searchVal)}" style="width:100%"><div class="results" id="results" hidden></div></div>\` : ""}
  <div class="grid">
    \${v.leaderboard.map((row, i) => {
      const n = f.nominations.find((x) => x.id === row.id), m = n.movie;
      const voted = me && n.votes.includes(me);
      const meta = [m.year, m.runtime ? m.runtime + " min" : null, ...(m.genres || [])].filter(Boolean).join(" · ");
      return \`<article class="card movie \${picked?.id === n.id ? "picked" : ""}">
        <div class="poster \${n.status === "loading" ? "loading" : ""}" style="\${m.poster_url ? "background-image:url('" + esc(m.poster_url) + "')" : ""}"><span class="rank">\${row.votes} ♥</span></div>
        <div class="body">
          <h3>\${esc(m.title || "Loading…")}</h3>
          <div class="meta">\${esc(meta)}</div>
          \${m.overview ? \`<div class="ov">\${esc(m.overview)}</div>\` : ""}
          <div class="meta">\${esc(row.voters.join(", "))} · added by \${esc(name(n.by))}</div>
          \${n.status === "error" ? \`<div class="err small">\${esc(n.error)}</div>\` : ""}
        </div>
        <div class="actions">
          \${me ? \`<button class="\${voted ? "on" : "ghost"}" data-vote="\${n.id}">\${voted ? "Voted ✓" : "Vote"}</button>\` : ""}
          \${m.trailer_url ? \`<a class="btn" href="\${esc(m.trailer_url)}" target="_blank" rel="noopener" style="padding:7px 10px">▶ Trailer</a>\` : ""}
          \${me ? \`<button class="ghost" data-pickmovie="\${n.id}">Pick</button>\` : ""}
          \${me && n.by === me ? \`<button class="ghost" data-withdraw="\${n.id}" title="Remove">✕</button>\` : ""}
        </div>
      </article>\`;
    }).join("") || '<p class="muted">No movies yet.</p>'}
  </div>

  <h2>Notes</h2>
  <ul class="notes">\${f.notes.map((n) => \`<li class="card">\${esc(n.text)} <span class="muted small">— \${esc(name(n.by))}</span></li>\`).join("") || '<li class="muted">No notes.</li>'}</ul>
  \${me ? \`<form class="row" id="addnote"><input name="text" placeholder="Snacks, whose place, start time…" maxlength="1000" style="flex:1" required><button class="ghost">Add</button></form>\` : ""}

  <h2>Share</h2>
  <div class="card share">
    <label>Link for friends<input readonly value="\${esc(boot.shareUrl)}" onclick="this.select()"></label>
    \${me ? \`<label>Your personal link — paste it into Claude or ChatGPT (with the asbard connector: <code>\${esc(boot.origin)}/mcp</code>)<input readonly value="\${esc(boot.shareUrl + "?p=" + token)}" onclick="this.select()"></label>\` : ""}
  </div>

  <h2>Activity</h2>
  <ul class="activity">\${doc.activity.map((a) => \`<li><b>\${esc(a.name)}</b>\${a.via === "agent" ? \` <span class="agent">via \${esc(a.agent || "AI")}</span>\` : ""} \${esc(a.summary)} · \${ago(a.at)}</li>\`).join("")}</ul>
  \`;

  if (focus === "q") { const q = document.getElementById("q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  wire();
}

function wire() {
  const f = doc.fields, me = doc.you?.participant_id;
  document.getElementById("join")?.addEventListener("submit", (e) => { e.preventDefault(); send([{ op: "join", params: { name: new FormData(e.target).get("name") } }]); });
  document.getElementById("adddate")?.addEventListener("submit", (e) => { e.preventDefault(); send([{ op: "add_date_options", params: { dates: [new FormData(e.target).get("date")] } }]); });
  document.getElementById("addnote")?.addEventListener("submit", (e) => { e.preventDefault(); send([{ op: "add_note", params: { text: new FormData(e.target).get("text") } }]); });
  app.querySelectorAll("[data-avail]").forEach((b) => b.onclick = () => {
    const date = b.dataset.avail;
    const mine = f.date_options.filter((o) => o.available.includes(me)).map((o) => o.date);
    const next = mine.includes(date) ? mine.filter((d) => d !== date) : [...mine, date];
    send([next.length ? { op: "set_availability", params: { available_dates: next, replace: true } } : { op: "set_availability", params: { unavailable_dates: [date], replace: false } }]);
  });
  app.querySelectorAll("[data-vote]").forEach((b) => b.onclick = () => {
    const n = f.nominations.find((x) => x.id === b.dataset.vote);
    send([{ op: n.votes.includes(me) ? "unvote" : "vote", params: { nomination_ids: [n.id] } }]);
  });
  app.querySelectorAll("[data-withdraw]").forEach((b) => b.onclick = () => confirm("Remove this nomination?") && send([{ op: "withdraw_nomination", params: { nomination_id: b.dataset.withdraw } }]));
  app.querySelectorAll("[data-pickmovie]").forEach((b) => b.onclick = () => send([{ op: "decide", params: { nomination_id: b.dataset.pickmovie } }]));
  app.querySelectorAll("[data-pickdate]").forEach((b) => b.onclick = () => send([{ op: "decide", params: { date: b.dataset.pickdate } }]));

  const q = document.getElementById("q"), box = document.getElementById("results");
  if (!q) return;
  let timer;
  q.oninput = () => {
    clearTimeout(timer);
    if (!q.value.trim()) { box.hidden = true; return; }
    timer = setTimeout(async () => {
      const res = await fetch("/api/d" + path + "/search?provider=movies&q=" + encodeURIComponent(q.value));
      const data = await res.json();
      if (!res.ok) { toast(data.error); return; }
      box.innerHTML = data.results.map((r) => \`<button class="result" data-id="\${r.id}"><img src="\${esc(r.poster_thumb || "")}" alt=""><span><b>\${esc(r.title)}</b> <span class="muted">\${r.year || ""}</span><br><span class="muted small">\${esc(r.overview)}</span></span></button>\`).join("") || '<div class="result muted">No matches</div>';
      box.hidden = false;
      box.querySelectorAll("[data-id]").forEach((b) => b.onclick = async () => {
        box.hidden = true; q.value = "";
        await send([{ op: "nominate", params: { movies: [{ tmdb_id: Number(b.dataset.id) }] } }]);
      });
    }, 250);
  };
}

render();
connect();
// Refresh relative times once a minute, but never while someone is typing.
setInterval(() => { if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return; render(); }, 60000);
`;
