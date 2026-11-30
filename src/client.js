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
  const open = new Set(); // expanded suggestion tiles
  const adding = { date: false, movie: false, note: false };
  let drawer = false;
  const app = document.getElementById("app");

  // One crayon color per person, in join order (Craft "bright" strength; ink text reads on all of them).
  const CRAYONS = ["#56ABB9", "#E9C959", "#4AA25E", "#C7A1B6", "#EA9D51", "#528BAB", "#EE6B3A", "#BB9030", "#5D6F55", "#754054"];

  // ---------- helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const d8 = (d) => new Date(d + "T12:00:00Z");
  const fmt = (d, o) => d8(d).toLocaleDateString("en-US", { timeZone: "UTC", ...o });
  const dowLong = (d) => fmt(d, { weekday: "long" });
  const md = (d) => fmt(d, { month: "short", day: "numeric" });
  const ago = (iso) => {
    const s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + " min ago";
    if (s < 86400) return Math.floor(s / 3600) + " h ago";
    return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };
  const plural = (n, one, many) => n + "\u00a0" + (n === 1 ? one : many);
  const listJoin = (a) => (a.length <= 1 ? a.join("") : a.length === 2 ? a.join(" and ") : a.slice(0, -1).join(", ") + " and " + a.at(-1));
  const colorOf = (pid) => CRAYONS[Math.max(0, doc.participants.findIndex((p) => p.id === pid)) % CRAYONS.length];

  function initials() {
    const out = {};
    const firsts = doc.participants.map((p) => (p.name.trim()[0] || "?").toUpperCase());
    doc.participants.forEach((p, i) => {
      const clash = firsts.filter((f) => f === firsts[i]).length > 1;
      out[p.id] = clash ? (p.name.trim().slice(0, 2) || "?").replace(/^./, (c) => c.toUpperCase()) : firsts[i];
    });
    return out;
  }

  // The same row of people, in the same order, on every night and movie (small multiples).
  function markers(onIds, verb) {
    const ini = initials();
    const names = doc.participants.filter((p) => onIds.includes(p.id)).map((p) => p.name);
    return '<span class="pms" role="img" aria-label="' + esc(names.length ? listJoin(names) + " " + verb : "no one yet") + '">' +
      doc.participants.map((p) => {
        const on = onIds.includes(p.id);
        return '<span class="pm' + (on ? " on" : "") + '"' + (on ? ' style="--c:' + colorOf(p.id) + '"' : "") +
          ' title="' + esc(p.name + (on ? " " + verb : ": not yet")) + '">' + esc(ini[p.id]) + "</span>";
      }).join("") + "</span>";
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

  // ---------- state of play ----------
  function standings() {
    const f = doc.fields, v = doc.view;
    const pickedId = f.decision?.nomination_id || null;
    const pickedDate = f.decision?.date || null;
    const decided = !!(pickedId || pickedDate);
    const top = v.leaderboard[0]?.votes || 0;
    const leaderIds = pickedId ? [pickedId] : top > 0 ? v.leaderboard.filter((r) => r.votes === top).map((r) => r.id) : [];
    const bestDate = !pickedDate && v.best_dates[0]?.available ? v.best_dates[0].date : null;
    return { pickedId, pickedDate, decided, top, leaderIds, bestDate };
  }

  // One sentence with the answer. Movie titles are italic, as titles are in prose.
  function answerHtml(st) {
    const f = doc.fields, v = doc.view, n = doc.participants.length;
    const title = (id) => "<em>" + esc(f.nominations.find((x) => x.id === id)?.movie.title || "a movie") + "</em>";
    if (st.decided) {
      const what = st.pickedId ? title(st.pickedId) : "a movie still to pick";
      const when = st.pickedDate ? esc(dowLong(st.pickedDate) + ", " + md(st.pickedDate)) : "a night still to pick";
      return "It's set: " + what + " on " + when + ".";
    }
    const parts = [];
    if (st.leaderIds.length > 1) parts.push(listJoin(st.leaderIds.slice(0, 3).map(title)) + " are tied at " + plural(st.top, "vote", "votes"));
    else if (st.leaderIds.length === 1) parts.push(title(st.leaderIds[0]) + " leads with " + plural(st.top, "vote", "votes"));
    const bd = v.best_dates[0];
    if (bd && bd.available > 0) {
      parts.push(bd.everyone && n > 1
        ? "everyone can make " + esc(dowLong(bd.date) + ", " + md(bd.date))
        : esc(dowLong(bd.date) + ", " + md(bd.date)) + " works for " + bd.available + "\u00a0of\u00a0" + n);
    }
    if (!parts.length) return f.nominations.length || f.date_options.length
      ? "No one has voted or picked a night yet."
      : "Nothing here yet. Add the nights you can make and suggest a few movies.";
    const s = parts.join(", and ");
    return (s.startsWith("<") ? s : s[0].toUpperCase() + s.slice(1)) + ".";
  }

  function waiting() {
    const w = doc.view.waiting_on;
    const groups = { "nights and votes": [], nights: [], votes: [] };
    for (const p of new Set([...w.dates, ...w.votes])) {
      const d = w.dates.includes(p), v = w.votes.includes(p);
      groups[d && v ? "nights and votes" : d ? "nights" : "votes"].push(p);
    }
    const bits = Object.entries(groups).filter(([, ps]) => ps.length).map(([k, ps]) => listJoin(ps) + " for " + k);
    return bits.length ? "Waiting on " + bits.join("; ") + "." : "";
  }

  // ---------- render ----------
  function render() {
    const f = doc.fields, v = doc.view, me = doc.you?.participant_id;
    const n = doc.participants.length;
    const st = standings();
    const name = (pid) => doc.participants.find((p) => p.id === pid)?.name || "someone";
    const ini = initials();
    const focusId = document.activeElement?.id;
    const searchVal = document.getElementById("q")?.value || "";
    const nom = (id) => f.nominations.find((x) => x.id === id);
    const metaOf = (m) => [m.year, m.runtime ? m.runtime + " min" : null, (m.genres || []).slice(0, 2).join(", ").toLowerCase() || null].filter(Boolean).join(", ");
    const leaders = st.leaderIds.map(nom).filter(Boolean);
    const suggestions = v.leaderboard.map((r) => nom(r.id)).filter((x) => x && !st.leaderIds.includes(x.id));
    const w = st.decided ? "" : waiting();

    const leaderCard = (x) => {
      const m = x.movie, voted = me && x.votes.includes(me), picked = x.id === st.pickedId;
      return `<article class="tile leader" aria-label="${esc(m.title || "Movie")}">
        <div class="poster ${x.status === "loading" ? "loading" : ""}" ${m.poster_url ? `style="background-image:url('${esc(m.poster_url)}')"` : ""} role="img" aria-label="${esc((m.title || "Movie") + " poster")}"></div>
        <div class="lhead">
          <h3 class="t">${esc(m.title || "Loading…")}</h3>
          <p class="meta">${esc(metaOf(m))}</p>
          <div class="votes">${markers(x.votes, "voted for it")}<span class="badge">${x.votes.length}&nbsp;of&nbsp;${n}&nbsp;votes</span></div>
        </div>
        ${m.overview ? `<p class="ov">${esc(m.overview)}</p>` : ""}
        <div class="actions">
          ${me ? `<button class="pill small ${voted ? "on" : ""}" data-vote="${x.id}" aria-pressed="${!!voted}">${voted ? "✓ Voted" : "Vote"}</button>` : ""}
          ${m.trailer_url ? `<a class="pill small" href="${esc(m.trailer_url)}" target="_blank" rel="noopener">Watch trailer</a>` : ""}
          ${me ? `<button class="pill small ${picked ? "" : "primary"}" data-pickmovie="${x.id}">${picked ? "Unpick" : "Pick for the night"}</button>` : ""}
          ${me && x.by === me ? `<button class="link" data-withdraw="${x.id}">Remove</button>` : ""}
        </div>
      </article>`;
    };

    const suggestionTile = (x) => {
      const m = x.movie, voted = me && x.votes.includes(me), isOpen = open.has(x.id);
      return `<article class="tile sugg">
        <span class="poster ${x.status === "loading" ? "loading" : ""}" ${m.poster_url ? `style="background-image:url('${esc(m.poster_url)}')"` : ""}></span>
        <button class="open" data-open="${x.id}" aria-expanded="${isOpen}">
          <span class="t">${esc(m.title || "Loading…")}</span>
          <span class="meta">${esc(metaOf(m))}${x.status === "error" ? " (details unavailable)" : ""}</span>
        </button>
        <span class="badge n" title="${esc(plural(x.votes.length, "vote", "votes"))}">${x.votes.length}</span>
        <div class="foot">
          ${markers(x.votes, "voted for it")}
          ${me ? `<button class="pill small ${voted ? "on" : ""}" data-vote="${x.id}" aria-pressed="${!!voted}">${voted ? "✓ Voted" : "Vote"}</button>` : ""}
        </div>
        ${isOpen ? `<div class="detail">
          ${m.overview ? `<p>${esc(m.overview)}</p>` : ""}
          <p class="muted" style="font-size:13px">Suggested by ${esc(name(x.by))}</p>
          <div class="actions">
            ${m.trailer_url ? `<a class="pill small" href="${esc(m.trailer_url)}" target="_blank" rel="noopener">Watch trailer</a>` : ""}
            ${me ? `<button class="link" data-pickmovie="${x.id}">Pick for the night</button>` : ""}
            ${me && x.by === me ? `<button class="link" data-withdraw="${x.id}">Remove</button>` : ""}
          </div>
        </div>` : ""}
      </article>`;
    };

    app.innerHTML = `
<header class="top wrap">
  <div class="bar">
    <a class="wordmark" href="/">asbard</a>
    <div class="right">
      <span class="live ${live ? "on" : ""}" id="live">${live ? "Live" : "Connecting"}</span>
      <button class="pill small" id="share" aria-expanded="${drawer}">Invite friends</button>
    </div>
  </div>
  <p class="doc-title">${esc(doc.title)}</p>
  <p class="answer">${answerHtml(st)}</p>
  ${w ? `<p class="waiting">${esc(w)}</p>` : ""}
  <div class="legend" aria-label="People">
    ${doc.participants.map((p) => `<span class="p"><span class="pm on" style="--c:${colorOf(p.id)}" aria-hidden="true">${esc(ini[p.id])}</span>${esc(p.name)}${p.id === me ? " (you)" : ""}</span>`).join("") || '<span class="muted">No one has joined yet.</span>'}
  </div>
</header>

<div class="drawer wrap">
  ${me ? "" : `<form class="join" id="join"><span>Join to add your nights and votes.</span><input name="name" placeholder="Your name" required maxlength="60" autocomplete="given-name" aria-label="Your name"><button class="pill primary">Join</button></form>`}
  ${drawer ? `<div class="panel">
    <label>Link for friends. Each person joins with their name.<input readonly value="${esc(boot.shareUrl)}" data-copy></label>
    ${me ? `<label>Your personal link. Paste it into Claude or ChatGPT to make changes by chatting.<input readonly value="${esc(boot.shareUrl + "?p=" + token)}" data-copy></label>
    <p class="muted" style="margin:0;font-size:13px">Connect your AI once by adding <code>${esc(boot.origin)}/mcp</code> as a custom connector.</p>` : ""}
  </div>` : ""}
</div>

<nav class="tabs wrap" aria-label="Sections">
  <a class="pill small" href="#when">When</a>
  <a class="pill small" href="#what">What</a>
  <a class="pill small" href="#notes">Notes</a>
  <a class="pill small" href="#activity">Activity</a>
</nav>

<div class="board wrap">
  <section class="folder when" id="when" aria-labelledby="h-when">
    <div class="tab"><h2 id="h-when">When</h2><span class="count">${f.date_options.length}</span></div>
    <div class="tiles">
      ${f.date_options.map((o) => {
        const mine = me && o.available.includes(me);
        const cls = o.date === st.pickedDate ? "picked" : o.date === st.bestDate ? "best" : "";
        return `<article class="tile night ${cls}">
          <div class="head">
            <span class="when-day"><span class="stamp">${esc(dowLong(o.date))}</span>${esc(md(o.date))}</span>
            <span class="badge">${o.available.length}&nbsp;of&nbsp;${n}</span>
          </div>
          ${markers(o.available, "can come")}
          ${me || cls ? `<div class="foot">
            ${me ? `<button class="pill small ${mine ? "on" : ""}" data-avail="${o.date}" aria-pressed="${!!mine}">${mine ? "✓ I'm in" : "I can come"}</button>` : "<span></span>"}
            ${o.date === st.pickedDate ? '<span class="badge red">The night</span>' : o.date === st.bestDate ? '<span class="badge lime">Best so far</span>' : ""}
            ${me ? `<button class="link" data-pickdate="${o.date}">${o.date === st.pickedDate ? "Unpick" : "Pick this night"}</button>` : ""}
          </div>` : ""}
        </article>`;
      }).join("") || '<p class="empty">No nights yet. Add the ones you can make.</p>'}
    </div>
    ${me ? `<div class="add">${adding.date
      ? `<form id="adddate"><input type="date" name="date" required aria-label="Date"><button class="pill small primary">Add night</button><button type="button" class="link" data-cancel="date">Cancel</button></form>`
      : `<button class="pill small" data-adding="date">+ Add a night</button>`}</div>` : ""}
  </section>

  <section class="folder what" id="what" aria-labelledby="h-what">
    <div class="tab"><h2 id="h-what">What</h2><span class="count">${f.nominations.length}</span></div>
    ${leaders.length ? `<p class="section-label">${st.pickedId ? "The pick" : leaders.length > 1 ? "Tied for the lead" : "Current leader"}</p>
    <div class="leaders">${leaders.map(leaderCard).join("")}</div>` : ""}
    <p class="section-label">${leaders.length ? "Suggested" : "Suggested movies"}</p>
    ${me ? `<div class="add" style="margin:0 0 12px">${adding.movie
      ? `<div class="search"><input id="q" placeholder="Search for a movie to suggest" autocomplete="off" value="${esc(searchVal)}" aria-label="Search for a movie"><div class="results" id="results" hidden></div></div>`
      : `<button class="pill small" data-adding="movie">+ Suggest a movie</button>`}</div>` : ""}
    <div class="tiles">
      ${suggestions.map(suggestionTile).join("") || `<p class="empty">${f.nominations.length ? "Nothing else suggested yet." : "No movies yet. Suggest one, or tell your AI your top five."}</p>`}
    </div>
  </section>

  <div class="stack">
    <section class="folder notes" id="notes" aria-labelledby="h-notes">
      <div class="tab"><h2 id="h-notes">Notes</h2><span class="count">${f.notes.length}</span></div>
      <div class="tiles">
        ${f.notes.map((nt) => `<article class="tile note"><p>${esc(nt.text)}</p><span class="by">${esc(name(nt.by))}</span></article>`).join("") || '<p class="empty">Snacks, whose place, start time.</p>'}
      </div>
      ${me ? `<div class="add">${adding.note
        ? `<form id="addnote"><input name="text" placeholder="Bring popcorn" maxlength="1000" required aria-label="Note"><button class="pill small primary">Add note</button><button type="button" class="link" data-cancel="note">Cancel</button></form>`
        : `<button class="pill small" data-adding="note">+ Add a note</button>`}</div>` : ""}
    </section>

    <section class="folder activity" id="activity" aria-labelledby="h-activity">
      <div class="tab"><h2 id="h-activity">Activity</h2></div>
      <ul class="feed">
        ${doc.activity.filter((a) => a.via !== "system").slice(0, 12).map((a) => `<li><span><span class="who">${esc(a.name)}</span>${a.via === "agent" ? ` <span class="badge">via ${esc(a.agent || "AI")}</span>` : ""} ${esc(a.summary)}</span><time class="stamp" datetime="${esc(a.at)}">${esc(ago(a.at))}</time></li>`).join("")}
      </ul>
    </section>
  </div>
</div>`;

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
    el.textContent = live ? "Live" : "Connecting";
  }

  // ---------- events ----------
  function wire() {
    const f = doc.fields, me = doc.you?.participant_id;
    const on = (sel, fn) => app.querySelectorAll(sel).forEach((el) => el.addEventListener("click", () => fn(el)));
    const submit = (id, fn) => document.getElementById(id)?.addEventListener("submit", (e) => { e.preventDefault(); fn(new FormData(e.target)); });

    document.getElementById("share")?.addEventListener("click", () => { drawer = !drawer; render(); });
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
      const x = f.nominations.find((y) => y.id === b.dataset.vote);
      send([{ op: x.votes.includes(me) ? "unvote" : "vote", params: { nomination_ids: [x.id] } }]);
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
        box.innerHTML = data.results.map((r) => `<button class="result" data-id="${r.id}"><img src="${esc(r.poster_thumb || "")}" alt=""><span><strong>${esc(r.title)}</strong> <span class="meta">${r.year || ""}</span><br><span class="meta">${esc(r.overview)}</span></span></button>`).join("")
          || '<p class="empty" style="padding:8px">No matches. Try another spelling.</p>';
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
