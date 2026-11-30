// Browser code for the movie-night board. Served as text: APP_JS = `(${clientMain})()`.
// Nothing outside this function is available in the browser.

export function clientMain() {
  const boot = window.__ASBARD__;
  const path = location.pathname.replace(/\/$/, "");
  const tokenKey = "asbard:" + path;
  let token = new URLSearchParams(location.search).get("p");
  if (token) localStorage.setItem(tokenKey, token);
  else if ((token = localStorage.getItem(tokenKey))) history.replaceState(null, "", path + "?p=" + token);

  let doc = boot.doc;
  let live = false;
  const open = new Set(); // expanded movie cards
  const adding = { date: false, movie: false, note: false };
  let drawer = null; // "share" | null
  const app = document.getElementById("app");

  // ---------- helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const d8 = (d) => new Date(d + "T12:00:00Z");
  const dow = (d) => d8(d).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  const dowLong = (d) => d8(d).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  const md = (d) => d8(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const ago = (iso) => {
    const s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return "now";
    if (s < 3600) return Math.floor(s / 60) + "m";
    if (s < 86400) return Math.floor(s / 3600) + "h";
    return Math.floor(s / 86400) + "d";
  };
  const plural = (n, one, many) => n + "\u00a0" + (n === 1 ? one : many);
  const listJoin = (a) => (a.length <= 1 ? a.join("") : a.length === 2 ? a.join(" and ") : a.slice(0, -1).join(", ") + " and " + a.at(-1));

  function initials(people) {
    const out = {};
    const firsts = people.map((p) => (p.name.trim()[0] || "?").toUpperCase());
    people.forEach((p, i) => {
      const clash = firsts.filter((f) => f === firsts[i]).length > 1;
      out[p.id] = clash ? (p.name.trim().slice(0, 2) || "?").replace(/^./, (c) => c.toUpperCase()) : firsts[i];
    });
    return out;
  }

  // One marker per person, always in the same order: the board's shared visual vocabulary.
  function markers(onIds, verb) {
    const ini = initials(doc.participants);
    return '<span class="pms" role="img" aria-label="' + esc(summaryOf(onIds, verb)) + '">' +
      doc.participants.map((p) => {
        const on = onIds.includes(p.id);
        return '<span class="pm' + (on ? " on" : "") + '" title="' + esc(p.name + (on ? " " + verb : " hasn't said")) + '">' + esc(ini[p.id]) + "</span>";
      }).join("") + "</span>";
  }
  function summaryOf(onIds, verb) {
    const names = doc.participants.filter((p) => onIds.includes(p.id)).map((p) => p.name);
    return names.length ? listJoin(names) + " " + verb : "no one yet";
  }

  // ---------- network ----------
  async function send(ops) {
    const res = await fetch("/api/d" + path + "/ops", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ops, p: token }) });
    const data = await res.json().catch(() => ({ error: "The server sent an unreadable reply. Try again." }));
    if (!res.ok || data.error) { toast(data.error || "That didn't save. Try again."); return null; }
    if (data.joined) {
      token = data.joined.token;
      localStorage.setItem(tokenKey, token);
      history.replaceState(null, "", path + "?p=" + token);
      connect(true);
    }
    doc = data.document;
    render();
    return data;
  }

  function toast(msg) {
    const t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 4000);
  }

  let ws, retry = 0, pinger;
  function connect(force) {
    if (ws && force) { ws.onclose = null; ws.close(); }
    const u = location.origin.replace(/^http/, "ws") + path + "/ws" + (token ? "?p=" + encodeURIComponent(token) : "");
    try { ws = new WebSocket(u); } catch { return; }
    ws.onopen = () => {
      live = true; retry = 0; renderLive();
      clearInterval(pinger);
      pinger = setInterval(() => ws.readyState === 1 && ws.send("ping"), 30000);
    };
    ws.onmessage = (e) => {
      if (e.data === "pong") return;
      const m = JSON.parse(e.data);
      if (m.type === "doc" && m.doc.version >= doc.version) { doc = m.doc; render(); }
    };
    ws.onclose = () => { live = false; renderLive(); setTimeout(() => connect(), Math.min(15000, 1000 * 2 ** retry++)); };
  }

  // ---------- the answer, in one sentence ----------
  function answer() {
    const f = doc.fields, v = doc.view, n = doc.participants.length;
    const picked = f.nominations.find((x) => x.id === f.decision?.nomination_id);
    const pickedDate = f.decision?.date;
    if (picked || pickedDate) {
      const what = picked ? picked.movie.title || "the movie" : "a movie still to pick";
      const when = pickedDate ? dowLong(pickedDate) + ", " + md(pickedDate) : "a date still to pick";
      return "It's set: " + what + " on " + when + ".";
    }
    const parts = [];
    const lb = v.leaderboard.filter((r) => r.votes > 0);
    if (lb.length) {
      const top = lb.filter((r) => r.votes === lb[0].votes);
      parts.push(top.length > 1
        ? listJoin(top.slice(0, 3).map((r) => r.title || "a movie")) + " are tied at " + plural(lb[0].votes, "vote", "votes")
        : (top[0].title || "A movie") + " leads with " + plural(top[0].votes, "vote", "votes"));
    }
    const bd = v.best_dates.filter((d) => d.available > 0);
    if (bd.length) {
      const d = bd[0];
      parts.push(d.everyone && n > 1
        ? "everyone can make " + dowLong(d.date) + ", " + md(d.date)
        : dowLong(d.date) + ", " + md(d.date) + " works for " + d.available + "\u00a0of\u00a0" + n);
    }
    if (!parts.length) return f.nominations.length || f.date_options.length
      ? "No one has voted or picked a date yet."
      : "Nothing here yet. Add the nights you can make and a few movies.";
    const s = parts.join(", and ");
    return s[0].toUpperCase() + s.slice(1) + ".";
  }

  function waiting() {
    const w = doc.view.waiting_on;
    const groups = { "dates and votes": [], dates: [], votes: [] };
    for (const p of new Set([...w.dates, ...w.votes])) {
      const d = w.dates.includes(p), v = w.votes.includes(p);
      groups[d && v ? "dates and votes" : d ? "dates" : "votes"].push(p);
    }
    const bits = Object.entries(groups).filter(([, ps]) => ps.length).map(([k, ps]) => listJoin(ps) + " for " + k);
    return bits.length ? "Waiting on " + bits.join("; ") + "." : "";
  }

  // ---------- render ----------
  function render() {
    const f = doc.fields, v = doc.view, me = doc.you?.participant_id;
    const n = doc.participants.length;
    const name = (pid) => doc.participants.find((p) => p.id === pid)?.name || "someone";
    const ini = initials(doc.participants);
    const pickedId = f.decision?.nomination_id, pickedDate = f.decision?.date;
    const decided = !!(pickedId || pickedDate);
    const leadDate = !decided && v.best_dates[0]?.available ? v.best_dates[0].date : null;
    const focusId = document.activeElement?.id;
    const searchVal = document.getElementById("q")?.value || "";
    const scrollX = document.querySelector(".board")?.scrollLeft || 0;

    const dates = [...f.date_options]; // chronological: the natural order for dates
    const maxVotes = Math.max(1, ...v.leaderboard.map((r) => r.votes));

    app.innerHTML = `
<header class="top">
  <div class="bar">
    <p class="doc-title"><a class="brand" href="/">asbard</a> &nbsp;<b>${esc(doc.title)}</b></p>
    <div class="tools">
      <span class="live ${live ? "on" : ""}" id="live">${live ? "live" : "connecting"}</span>
      <button class="quiet" id="share" aria-expanded="${drawer === "share"}">Invite and AI link</button>
    </div>
  </div>
  <p class="answer">${esc(answer())}</p>
  ${!decided && waiting() ? `<p class="waiting">${esc(waiting())}</p>` : ""}
  <div class="legend" aria-label="People">
    ${doc.participants.map((p) => `<span class="p ${p.id === me ? "me" : ""}"><span class="pm on" aria-hidden="true">${esc(ini[p.id])}</span>${esc(p.name)}${p.id === me ? " (you)" : ""}</span>`).join("") || '<span class="muted">No one has joined yet.</span>'}
  </div>
</header>

<div class="drawer">
  ${me ? "" : `<form class="join" id="join"><span>Join to add your dates and picks.</span><input name="name" placeholder="Your name" required maxlength="60" autocomplete="given-name" aria-label="Your name"><button class="btn">Join</button></form>`}
  ${drawer === "share" ? `<div class="panel">
    <label>Link for friends (each person joins with their name)<input readonly value="${esc(boot.shareUrl)}" data-copy></label>
    ${me ? `<label>Your personal link: paste it into Claude or ChatGPT<input readonly value="${esc(boot.shareUrl + "?p=" + token)}" data-copy></label>
    <p class="muted" style="margin:0;font-size:.88rem">Connect the AI once by adding <code>${esc(boot.origin)}/mcp</code> as a custom connector.</p>` : ""}
  </div>` : ""}
</div>

<nav class="nav" aria-label="Lists">
  <a href="#when" data-nav="when">When <span class="num">${dates.length}</span></a>
  <a href="#what" data-nav="what">What <span class="num">${f.nominations.length}</span></a>
  <a href="#notes" data-nav="notes">Notes <span class="num">${f.notes.length}</span></a>
  <a href="#activity" data-nav="activity">Activity</a>
</nav>

<div class="board">
  <section class="list" id="when" aria-labelledby="h-when">
    <h2 id="h-when"><span>When</span><span class="num">${dates.length}</span></h2>
    <div class="cards">
      ${dates.map((o) => {
        const mine = me && o.available.includes(me);
        const cls = o.date === pickedDate ? "picked" : o.date === leadDate ? "lead" : "";
        return `<article class="card date ${cls}">
          <div class="d"><span class="day">${dow(o.date)} ${md(o.date)}</span><span class="count num"><b>${o.available.length}</b>&nbsp;of&nbsp;${n}</span></div>
          <div class="row">
            ${markers(o.available, "can come")}
            ${me ? `<button class="toggle ${mine ? "on" : ""}" data-avail="${o.date}" aria-pressed="${!!mine}">${mine ? "✓ I'm in" : "I can come"}</button>` : ""}
          </div>
          ${o.date === pickedDate || o.date === leadDate || me ? `<div class="row small">
            ${o.date === pickedDate ? '<span class="tag">The night</span>' : o.date === leadDate ? '<span class="tag">Best so far</span>' : "<span></span>"}
            ${me ? `<button class="quiet" data-pickdate="${o.date}">${o.date === pickedDate ? "Unpick" : "Pick this night"}</button>` : ""}
          </div>` : ""}
        </article>`;
      }).join("") || '<p class="empty">No nights yet. Add the ones you can make.</p>'}
    </div>
    ${me ? `<div class="add">${adding.date
      ? `<form id="adddate"><input type="date" name="date" required aria-label="Date"><button class="btn">Add night</button><button type="button" class="quiet" data-cancel="date">Cancel</button></form>`
      : `<button class="quiet" data-adding="date">+ Add a night</button>`}</div>` : ""}
  </section>

  <section class="list" id="what" aria-labelledby="h-what">
    <h2 id="h-what"><span>What</span><span class="num">${f.nominations.length}</span></h2>
    ${me ? `<div class="add" style="margin:0 0 .5rem">${adding.movie
      ? `<div class="search"><input id="q" placeholder="Search for a movie" autocomplete="off" value="${esc(searchVal)}" aria-label="Search for a movie" style="width:100%"><div class="results" id="results" hidden></div></div>`
      : `<button class="quiet" data-adding="movie">+ Add a movie</button>`}</div>` : ""}
    <div class="cards">
      ${v.leaderboard.map((row, i) => {
        const nom = f.nominations.find((x) => x.id === row.id), m = nom.movie;
        const voted = me && nom.votes.includes(me);
        const isOpen = open.has(nom.id);
        const cls = nom.id === pickedId ? "picked" : !decided && row.votes > 0 && row.votes === maxVotes ? "lead" : "";
        const meta = [m.year, m.runtime ? m.runtime + " min" : null, (m.genres || []).slice(0, 2).join(", ").toLowerCase() || null].filter(Boolean).join(", ");
        return `<article class="card movie ${cls}" aria-label="${esc((m.title || "Movie") + ", " + plural(row.votes, "vote", "votes"))}">
          <span class="rank num" aria-hidden="true">${row.votes ? v.leaderboard.findIndex((r) => r.votes === row.votes) + 1 : ""}</span>
          <span class="poster ${nom.status === "loading" ? "loading" : ""}" ${m.poster_url ? `style="background-image:url('${esc(m.poster_url)}')"` : ""}></span>
          <button class="open" data-open="${nom.id}" aria-expanded="${isOpen}">
            <span class="title">${esc(m.title || "Loading…")}</span>
            <span class="meta">${esc(meta)}${nom.status === "error" ? " (details unavailable)" : ""}</span>
          </button>
          <span class="count num" title="${esc(plural(row.votes, "vote", "votes"))}">${row.votes}<small>of ${n}</small></span>
          <div class="mfoot">
            ${markers(nom.votes, "voted for it")}
            ${me ? `<button class="toggle ${voted ? "on" : ""}" data-vote="${nom.id}" aria-pressed="${!!voted}">${voted ? "✓ Voted" : "Vote"}</button>` : ""}
          </div>
          ${isOpen ? `<div class="detail">
            ${m.overview ? `<p>${esc(m.overview)}</p>` : ""}
            <p class="muted" style="font-size:.85rem">Added by ${esc(name(nom.by))}${m.tmdb_url ? `, <a href="${esc(m.tmdb_url)}" target="_blank" rel="noopener">TMDB page</a>` : ""}</p>
            <div class="actions">
              ${m.trailer_url ? `<a href="${esc(m.trailer_url)}" target="_blank" rel="noopener">Watch trailer</a>` : ""}
              ${me ? `<button class="quiet" data-pickmovie="${nom.id}">${nom.id === pickedId ? "Unpick" : "Pick this movie"}</button>` : ""}
              ${me && nom.by === me ? `<button class="quiet" data-withdraw="${nom.id}">Remove</button>` : ""}
            </div>
          </div>` : ""}
        </article>`;
      }).join("") || '<p class="empty">No movies yet. Add one, or tell your AI your top five.</p>'}
    </div>
  </section>

  <section class="list" id="notes" aria-labelledby="h-notes">
    <h2 id="h-notes"><span>Notes</span><span class="num">${f.notes.length}</span></h2>
    <div class="cards">
      ${f.notes.map((nt) => `<article class="card note"><p>${esc(nt.text)}</p><span class="by">${esc(name(nt.by))}</span></article>`).join("") || '<p class="empty">Snacks, whose place, start time.</p>'}
    </div>
    ${me ? `<div class="add">${adding.note
      ? `<form id="addnote"><input name="text" placeholder="Bring popcorn" maxlength="1000" required aria-label="Note"><button class="btn">Add note</button><button type="button" class="quiet" data-cancel="note">Cancel</button></form>`
      : `<button class="quiet" data-adding="note">+ Add a note</button>`}</div>` : ""}
  </section>

  <section class="list" id="activity" aria-labelledby="h-activity">
    <h2 id="h-activity"><span>Activity</span></h2>
    <ul class="activity">
      ${doc.activity.filter((a) => a.via !== "system").map((a) => `<li><b>${esc(a.name)}</b>${a.via === "agent" ? ` <i>via ${esc(a.agent || "AI")}</i>` : ""} ${esc(a.summary)} <time class="num" datetime="${esc(a.at)}">${ago(a.at)}</time></li>`).join("")}
    </ul>
  </section>
</div>`;

    const board = document.querySelector(".board");
    if (board) board.scrollLeft = scrollX;
    if (focusId) {
      const el = document.getElementById(focusId);
      if (el) { el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); }
    }
    wire();
  }

  function renderLive() {
    const el = document.getElementById("live");
    if (!el) return;
    el.className = "live" + (live ? " on" : "");
    el.textContent = live ? "live" : "connecting";
  }

  // ---------- events ----------
  function wire() {
    const f = doc.fields, me = doc.you?.participant_id;
    const on = (sel, fn) => app.querySelectorAll(sel).forEach((el) => el.addEventListener("click", () => fn(el)));
    const submit = (id, fn) => document.getElementById(id)?.addEventListener("submit", (e) => { e.preventDefault(); fn(new FormData(e.target)); });

    document.getElementById("share")?.addEventListener("click", () => { drawer = drawer === "share" ? null : "share"; render(); });
    app.querySelectorAll("[data-copy]").forEach((el) => el.addEventListener("focus", () => {
      el.select();
      navigator.clipboard?.writeText(el.value).then(() => toast("Link copied"), () => {});
    }));
    submit("join", (fd) => send([{ op: "join", params: { name: fd.get("name") } }]));
    submit("adddate", async (fd) => { if (await send([{ op: "add_date_options", params: { dates: [fd.get("date")] } }])) { adding.date = false; render(); } });
    submit("addnote", async (fd) => { if (await send([{ op: "add_note", params: { text: fd.get("text") } }])) { adding.note = false; render(); } });
    on("[data-adding]", (b) => { adding[b.dataset.adding] = true; render(); document.querySelector(b.dataset.adding === "movie" ? "#q" : `#add${b.dataset.adding} input`)?.focus(); });
    on("[data-cancel]", (b) => { adding[b.dataset.cancel] = false; render(); });
    on("[data-open]", (b) => { const id = b.dataset.open; open.has(id) ? open.delete(id) : open.add(id); render(); });

    on("[data-avail]", (b) => {
      const date = b.dataset.avail;
      const mine = f.date_options.filter((o) => o.available.includes(me)).map((o) => o.date);
      const next = mine.includes(date) ? mine.filter((d) => d !== date) : [...mine, date];
      send([next.length
        ? { op: "set_availability", params: { available_dates: next, replace: true } }
        : { op: "set_availability", params: { unavailable_dates: [date], replace: false } }]);
    });
    on("[data-vote]", (b) => {
      const nom = f.nominations.find((x) => x.id === b.dataset.vote);
      send([{ op: nom.votes.includes(me) ? "unvote" : "vote", params: { nomination_ids: [nom.id] } }]);
    });
    on("[data-withdraw]", (b) => { if (confirm("Remove this movie from the board?")) send([{ op: "withdraw_nomination", params: { nomination_id: b.dataset.withdraw } }]); });
    // Unpicking one half of the decision keeps the other half.
    on("[data-pickmovie]", (b) => {
      const id = b.dataset.pickmovie, d = f.decision;
      send(d?.nomination_id === id
        ? [{ op: "decide", params: { clear: true } }, ...(d.date ? [{ op: "decide", params: { date: d.date } }] : [])]
        : [{ op: "decide", params: { nomination_id: id } }]);
    });
    on("[data-pickdate]", (b) => {
      const date = b.dataset.pickdate, d = f.decision;
      send(d?.date === date
        ? [{ op: "decide", params: { clear: true } }, ...(d.nomination_id ? [{ op: "decide", params: { nomination_id: d.nomination_id } }] : [])]
        : [{ op: "decide", params: { date } }]);
    });

    // Phone: highlight the list you're looking at in the sticky nav.
    const board = document.querySelector(".board");
    const nav = [...document.querySelectorAll("[data-nav]")];
    const mark = () => {
      if (!board || getComputedStyle(board).display !== "flex") return;
      const lists = [...board.querySelectorAll(".list")];
      let cur = lists[0]?.id;
      for (const l of lists) if (l.offsetLeft - board.scrollLeft <= board.clientWidth / 3) cur = l.id;
      nav.forEach((a) => a.classList.toggle("cur", a.dataset.nav === cur));
    };
    board?.addEventListener("scroll", mark, { passive: true });
    nav.forEach((a) => a.addEventListener("click", (e) => {
      const l = document.getElementById(a.dataset.nav);
      if (!board || !l || getComputedStyle(board).display !== "flex") return;
      e.preventDefault();
      l.scrollIntoView({ inline: "start", block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }));
    mark();

    // Movie search
    const q = document.getElementById("q"), box = document.getElementById("results");
    if (!q) return;
    let timer;
    q.addEventListener("keydown", (e) => { if (e.key === "Escape") { adding.movie = false; render(); } });
    q.addEventListener("input", () => {
      clearTimeout(timer);
      if (!q.value.trim()) { box.hidden = true; return; }
      timer = setTimeout(async () => {
        const res = await fetch("/api/d" + path + "/search?provider=movies&q=" + encodeURIComponent(q.value));
        const data = await res.json();
        if (!res.ok) { toast(data.error); return; }
        box.innerHTML = data.results.map((r) => `<button class="result" data-id="${r.id}"><img src="${esc(r.poster_thumb || "")}" alt=""><span><span>${esc(r.title)}</span> <span class="meta num">${r.year || ""}</span><br><span class="meta">${esc(r.overview)}</span></span></button>`).join("")
          || '<p class="empty" style="padding:.5rem .6rem;margin:0">No matches. Try another spelling.</p>';
        box.hidden = false;
        box.querySelectorAll("[data-id]").forEach((b) => b.addEventListener("click", async () => {
          adding.movie = false;
          await send([{ op: "nominate", params: { movies: [{ tmdb_id: Number(b.dataset.id) }] } }]);
        }));
      }, 250);
    });
  }

  render();
  connect();
  // Keep relative times fresh, but never while someone is typing.
  setInterval(() => { if (!["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) render(); }, 60000);
}
