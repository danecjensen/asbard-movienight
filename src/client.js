// Browser code for the movie-night board. Served as text: APP_JS = `(${clientMain})()`.
// Nothing outside this function is available in the browser.

export function clientMain() {
  const boot = window.__MOVIEBUNCH__;
  // The board's own address, also when we're on its phone wizard (/g/<space>/<doc>/<step>).
  // `path` is the board's API address: /gp/<id> for a party, /<space>/<doc> for a regular board.
  // (Older party links are /g/<space>/<doc>/<step>; the /g is dropped.)
  // A run of a guided path lives at /gp/<path>/<run>; its board's API address is /gp/<run>.
  const runM = location.pathname.match(/^\/gp\/([a-z0-9-]{3,40})\/([A-Za-z0-9]{6,32})(?=\/|\.|$)/);
  const path = runM
    ? `/gp/${runM[2]}`
    : (location.pathname.replace(/^\/g(?=\/)/, "").match(/^\/[A-Za-z0-9]+\/[A-Za-z0-9]+/) || [location.pathname.replace(/\/$/, "")])[0];
  const runBase = runM ? `/gp/${runM[1]}/${runM[2]}` : path; // the run's page address
  const wizard = boot.mode === "wizard";
  const isParty = path.startsWith("/gp/");
  const boardPage = isParty ? `${runBase}/board` : path; // where the full board lives
  const partyBoard = () => isParty || !!doc.party; // a movie party's board is only the pot and the pick
  const wizardBase = isParty ? runBase : `/g${path}`; // where the phone wizard lives
  const tokenKey = "moviebunch:" + path;
  let token = new URLSearchParams(location.search).get("p");
  if (token) localStorage.setItem(tokenKey, token);
  else if ((token = localStorage.getItem(tokenKey)) && !wizard) history.replaceState(null, "", boardPage + "?p=" + token);

  let doc = boot.doc;
  let live = false;
  const open = new Set(); // expanded suggestion tiles
  const adding = { date: false, movie: false, note: false };
  let drawer = false;
  // Guided picks (optional). Local, not-yet-sent choices live here so a live update doesn't wipe them.
  let setup = false;
  const setupOpts = { preset: "swipe", per_person: 5 };
  let rulesOpen = false;
  const swiped = new Map(); // nomination id -> like, sent but maybe not echoed back yet
  let ballot = [];
  let slip; // undefined = nothing chosen, null = blank slip, id = veto
  let runoffChoice = null;
  let dragging = false, pendingDoc = null;
  const app = document.getElementById("app");

  // Parties focus on Swipe match for now: the board's own "Use a guided pick…" entry (all processes) is hidden.
  const SHOW_BOARD_GUIDED_ENTRY = false;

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
      history.replaceState(null, "", (wizard ? location.pathname : boardPage) + "?p=" + token);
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
      if (m.type === "doc" && m.doc.version >= doc.version) {
        if (dragging) { pendingDoc = m.doc; return; }
        doc = m.doc; render();
      }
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
    const guided = f.process?.status === "running" || f.process?.status === "lobby";
    const leaderIds = pickedId ? [pickedId] : top > 0 && !guided ? v.leaderboard.filter((r) => r.votes === top).map((r) => r.id) : [];
    const bestDate = !pickedDate && v.best_dates[0]?.available ? v.best_dates[0].date : null;
    return { pickedId, pickedDate, decided, top, leaderIds, bestDate };
  }

  // One sentence with the answer. Movie titles are italic, as titles are in prose.
  function answerHtml(st) {
    const f = doc.fields, v = doc.view, n = doc.participants.length;
    const title = (id) => "<em>" + esc(f.nominations.find((x) => x.id === id)?.movie.title || "a movie") + "</em>";
    const gp = f.process;
    if (partyBoard()) {
      const pick = gp?.result?.nomination_id || st.pickedId;
      if (pick) return "It's set: " + title(pick) + ".";
      if (gp?.status === "running") {
        const label = gp.step?.type === "runoff" ? "tiebreaker" : gp.stages[gp.current].label.toLowerCase();
        return "Picking the movie with " + esc(gp.name) + ": step " + (gp.current + 1) + " of " + gp.stages.length + ", " + esc(label) + ". " + plural(gp.candidates.length, "movie is", "movies are") + " in the pot.";
      }
      if (gp?.status === "lobby") {
        const m = f.nominations.length;
        return m ? plural(m, "movie is", "movies are") + " in the pot from " + plural(gp.attendees.length, "person", "people") + " so far."
          : "The pot is empty. Everyone adds " + (gp.step?.per_person || 2) + " movies, then you swipe on each other's.";
      }
      return f.nominations.length ? plural(f.nominations.length, "movie is", "movies are") + " in the pot." : "Nothing in the pot yet.";
    }
    if (gp?.status === "lobby") {
      return "Getting ready to pick with " + esc(gp.name) + ": " + gp.attendees.length + "\u00a0" + (gp.attendees.length === 1 ? "person is" : "people are") + " in so far.";
    }
    if (gp?.status === "running") {
      const stage = gp.stages[gp.current];
      const label = gp.step?.type === "runoff" ? "tiebreaker" : stage.label.toLowerCase();
      let s = "Picking the movie with " + esc(gp.name) + ": step " + (gp.current + 1) + " of " + gp.stages.length + ", " + esc(label) + ".";
      const bd = v.best_dates[0];
      if (st.pickedDate) s += " The night is " + esc(dowLong(st.pickedDate) + ", " + md(st.pickedDate)) + ".";
      else if (bd && bd.available > 0) s += " " + esc(dowLong(bd.date) + ", " + md(bd.date)) + " works for " + bd.available + "\u00a0of\u00a0" + n + ".";
      return s;
    }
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
    const gp = doc.fields.process;
    if (gp?.status === "running" && gp.step) return guideWaiting(gp);
    if (partyBoard()) {
      if (gp?.status !== "lobby" || !gp.step?.per_person) return "";
      const still = gp.attendees.filter((a) => (gp.step.counts?.[a] || 0) < gp.step.per_person).map(nameOf);
      if (still.length) return "Waiting on " + listJoin(still) + " to add their movies.";
      return gp.attendees.length < (gp.min_people || 1) ? "Waiting for friends to join." : "Everyone's movies are in. Ready to swipe.";
    }
    const w = doc.view.waiting_on;
    const groups = { "nights and votes": [], nights: [], votes: [] };
    for (const p of new Set([...w.dates, ...w.votes])) {
      const d = w.dates.includes(p), v = w.votes.includes(p);
      groups[d && v ? "nights and votes" : d ? "nights" : "votes"].push(p);
    }
    const bits = Object.entries(groups).filter(([, ps]) => ps.length).map(([k, ps]) => listJoin(ps) + " for " + k);
    return bits.length ? "Waiting on " + bits.join("; ") + "." : "";
  }

  // ---------- guided picks ----------
  const nameOf = (pid) => doc.participants.find((p) => p.id === pid)?.name || "someone";
  const meId = () => doc.you?.participant_id;
  const ordinal = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");
  const nomById = (id) => doc.fields.nominations.find((x) => x.id === id);
  const titleOf = (id) => nomById(id)?.movie.title || "a movie";
  const pts = (n) => n + "\u00a0pt" + (n === 1 ? "" : "s");

  function guideWaiting(gp) {
    const st = gp.step, me = meId();
    const who = (ids) => listJoin(ids.map((id) => (id === me ? "you" : nameOf(id))));
    switch (st.type) {
      case "nominate": return st.waiting_on.length ? "Waiting on " + who(st.waiting_on) + " to suggest." : "";
      case "swipe": return st.waiting_on.length ? "Waiting on " + who(st.waiting_on) + " to swipe." : "";
      case "eliminate": return st.turn === me ? "Your turn to cut a movie." : nameOf(st.turn) + "'s turn to cut a movie.";
      case "veto": return st.waiting_on.length ? "Waiting on " + who(st.waiting_on) + " for veto slips." : "";
      case "vote": return st.waiting_on_count ? plural(st.waiting_on_count, "ballot", "ballots") + " still to come." : "";
      case "runoff": return st.waiting_on_count ? plural(st.waiting_on_count, "tie-breaking vote", "tie-breaking votes") + " still to come." : "";
    }
    return "";
  }

  // "how" comes from the engine as a phrase ("the most points", "drawn at random", …); make it a sentence.
  function howSentence(how = "") {
    if (how.startsWith("the most")) return `It got ${how}.`;
    if (how.includes("tie-breaking vote")) return `It won ${how}.`;
    if (how.includes("left")) return `It was ${how}.`;
    return how ? how[0].toUpperCase() + how.slice(1) + "." : "";
  }

  function historyLine(h) {
    return esc(h.text)
      .replace("{movies}", (h.ids || []).map((id) => "<em>" + esc(titleOf(id)) + "</em>").join(", "))
      .replace("{scores}", (h.scores || []).map((r) => "<em>" + esc(titleOf(r.id)) + "</em> " + r.n + "\u00a0" + r.unit + (r.n === 1 ? "" : "s")).join(", "));
  }

  function poster(id, cls = "gposter") {
    const n = nomById(id), m = n?.movie || {};
    return `<span class="${cls} ${n?.status === "loading" ? "loading" : ""}" ${m.poster_url ? `style="background-image:url('${esc(m.poster_url)}')"` : ""}></span>`;
  }
  const metaOf = (m) => [m.year, m.runtime ? m.runtime + " min" : null, (m.genres || []).slice(0, 2).join(", ").toLowerCase() || null].filter(Boolean).join(", ");

  // Everything we know about a movie, for an opened tile.
  function movieFacts(m) {
    const rows = [
      ["Directed by", (m.directors || []).join(" and ")],
      ["Starring", (m.cast || []).join(", ")],
      ["Genre", (m.genres || []).join(", ")],
      ["Runtime", m.runtime ? `${Math.floor(m.runtime / 60) ? `${Math.floor(m.runtime / 60)} h ` : ""}${m.runtime % 60} min` : ""],
      ["Released", m.year ? String(m.year) : ""],
      ["TMDB rating", m.rating ? `${m.rating.toFixed(1)} / 10` : ""],
    ].filter(([, v]) => v);
    return `${m.tagline ? `<p class="tagline">${esc(m.tagline)}</p>` : ""}
      ${m.overview ? `<p>${esc(m.overview)}</p>` : ""}
      ${rows.length ? `<dl class="facts">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
      <div class="actions">
        ${m.trailer_url ? `<a class="pill small" href="${esc(m.trailer_url)}" target="_blank" rel="noopener">Watch trailer</a>` : ""}
        ${m.tmdb_url ? `<a class="link" href="${esc(m.tmdb_url)}" target="_blank" rel="noopener">More on TMDB</a>` : ""}
      </div>`;
  }

  function gtile(id, extra = "", cls = "") {
    const m = nomById(id)?.movie || {};
    return `<article class="tile gtile ${cls}">${poster(id)}<div class="gt"><span class="t">${esc(m.title || "Loading…")}</span><span class="meta">${esc(metaOf(m))}</span></div>${extra}</article>`;
  }

  // The swipe preset's rules mention its suggestion count; keep them in step with the option.
  const presetRules = (key) => {
    const r = boot.presets?.[key]?.rules || "";
    return key === "swipe" ? r.replace("up to 5 movies", `up to ${setupOpts.per_person} movie${setupOpts.per_person === 1 ? "" : "s"}`) : r;
  };

  function setupPanel() {
    const presets = boot.presets || {};
    const sel = presets[setupOpts.preset];
    return `<section class="wrap"><div class="gpanel" aria-labelledby="g-setup">
      <div class="ghead"><h2 class="gname" id="g-setup">Pick the movie with a guided process</h2><button class="link" data-setup-close>Cancel</button></div>
      <p class="muted gintro">Turns movie night into a little game. Everyone gets the same steps; the board keeps score. Without one, the board works as usual.</p>
      <div class="presets" role="radiogroup" aria-label="Processes">
        ${Object.entries(presets).map(([key, pr]) => `<button class="preset ${setupOpts.preset === key ? "on" : ""}" role="radio" aria-checked="${setupOpts.preset === key}" data-preset="${key}">
          <span class="pname">${esc(pr.name)}</span><span class="pblurb">${esc(pr.blurb)}</span></button>`).join("")}
        <div class="preset own"><span class="pname">Your own rules</span><span class="pblurb">Tell your AI how your group picks, with your board link. For example: “Set up a guided pick: everyone suggests two movies, then we vote with 3-2-1 points, and ties go to whoever's hosting.”</span></div>
      </div>
      ${sel ? `<ol class="rules">${presetRules(setupOpts.preset).split("\n").map((r) => `<li>${esc(r)}</li>`).join("")}</ol>` : ""}
      ${setupOpts.preset === "swipe" ? `<label class="opt">Suggestions each <input type="number" min="1" max="10" value="${setupOpts.per_person}" id="perperson" aria-label="Suggestions each"></label>` : ""}
      <div class="gfoot"><button class="pill primary" data-setup-start>Start ${esc(sel?.name || "")}</button><span class="muted small">Everyone on the board takes part.</span></div>
    </div></section>`;
  }

  function guidePanel() {
    const gp = doc.fields.process;
    if (!gp) return setup && meId() ? setupPanel() : "";
    const me = meId();
    const steps = gp.stages.map((s, i) => {
      const at = gp.status === "lobby" ? 0 : gp.current; // in the lobby, the pot (step 1) is open
      const state = gp.status === "done" || (gp.status === "running" && i < at) ? "done" : i === at ? "now" : "later";
      return `<li class="${state}"${state === "now" ? ' aria-current="step"' : ""}><span class="dot">${state === "done" ? "✓" : i + 1}</span>${esc(s.label)}</li>`;
    }).join("");
    let body = "";
    if (gp.status === "lobby") {
      const isHost = gp.started_by === me;
      const alone = gp.attendees.length < (gp.min_people || 1), swipe = !!gp.step?.per_person;
      body = `<p class="glead">${partyBoard()
          ? alone ? `Waiting for friends. Swiping needs at least ${gp.min_people} people: send them the party link from Invite friends.` : "Once everyone's movies are in, start the swiping."
          : "Waiting for everyone to join. Send them the party link; they add their name on their phone."}</p>
        ${wzPeople(gp.attendees, { host: gp.started_by, counts: gp.step?.counts, per: gp.step?.per_person })}
        ${me && gp.you.taking_part && swipe ? potAdder(gp.stages[0], gp.step) : ""}
        ${partyBoard() ? "" : `<div class="wz-share"><input readonly value="${esc(partyUrl())}" aria-label="Party link" data-copy>
          <div class="wz-share-actions"><button class="pill small" data-wz-share>Share link</button><button class="pill small" data-wz-copy>Copy</button></div></div>`}
        ${!me ? "" : alone
          ? (partyBoard() && !drawer ? `<button class="pill primary" data-open-invite>Invite friends</button>` : "")
          : `<button class="pill primary" data-wz-begin>${swipe ? `Start swiping with ${gp.attendees.length}` : isHost ? `Everyone's here, start with ${gp.attendees.length}` : "Everyone's here? Start now"}</button>`}`;
    } else if (gp.status !== "running" && partyBoard()) {
      body = ""; // the pick leads the What folder below
    } else if (gp.status !== "running") {
      const r = gp.result;
      body = r ? `<div class="gresult">${poster(r.nomination_id, "gposter big")}<div><p class="gwin"><em>${esc(titleOf(r.nomination_id))}</em> wins.</p><p class="muted">${esc(howSentence(r.how))}</p>${me ? `<button class="pill small" data-endguide>Close</button>` : ""}</div></div>`
        : `<p>${esc(gp.history.at(-1)?.text || "Finished without a pick.")}</p>${me ? `<button class="pill small" data-endguide>Close</button>` : ""}`;
    } else if (!gp.you.taking_part) {
      body = `<p class="muted">You're watching this one; it started before you joined.</p>`;
    } else {
      body = stepBody(gp, me);
    }
    return `<section class="wrap guide"><div class="gpanel" aria-labelledby="g-name">
      <div class="ghead"><h2 class="gname" id="g-name">${esc(gp.name)}</h2>
        <div class="gacts">${partyBoard() && gp.status === "lobby" && gp.started_by === me ? "" : `<a class="link" href="${wizardBase}${token ? `?p=${encodeURIComponent(token)}` : ""}">Phone view</a>`}<button class="link" data-rules aria-expanded="${rulesOpen}">Rules</button>
        ${gp.status === "running" && me ? `<button class="link" data-advance>Skip ahead</button><button class="link" data-endguide>End</button>` : gp.status === "lobby" && me ? `<button class="link" data-endguide>Cancel</button>` : ""}</div></div>
      <ol class="stepper">${steps}</ol>
      ${rulesOpen ? `<ol class="rules">${gp.rules.split("\n").map((r) => `<li>${esc(r)}</li>`).join("")}</ol>` : ""}
      <div class="gbody">${body}</div>
      ${gp.history.length ? `<details class="ghist" ${gp.status !== "running" ? "open" : ""}><summary>What's happened (${gp.history.length})</summary><ul>${gp.history.map((h) => `<li>${historyLine(h)}</li>`).join("")}</ul></details>` : ""}
    </div></section>`;
  }

  // Adding your movies to the pot (board view), during the lobby or the suggest step.
  function potAdder(stage, st) {
    const n = stage.per_person, have = st.yours.length, left = n - have;
    return `<p class="glead">${have >= n ? `Your ${n === 1 ? "movie is" : `${n} movies are`} in the pot.` : stage.exact ? `Add ${left === n ? n : `${left} more`} movie${left === 1 ? "" : "s"} to the pot.` : `Suggest up to ${n} movies.`}</p>
      ${have && !partyBoard() ? `<div class="gtiles">${st.yours.map((id) => gtile(id)).join("")}</div>` : ""}
      ${have < n ? `<div class="search gsearch"><input id="q" placeholder="Search for a movie" autocomplete="off" aria-label="Search for a movie" value="${esc(document.getElementById("q")?.value || "")}"><div class="results" id="results" hidden></div></div>` : ""}`;
  }

  function stepBody(gp, me) {
    const st = gp.step, stage = gp.stages[gp.current];
    if (!st) return "";
    if (st.type === "nominate" && stage.exact) {
      return `${st.done.includes(me) ? `<p class="glead">Your movies are in the pot.</p>` : potAdder(stage, st)}
        <div class="gprog">${markers(st.done, "is done")}<span class="muted small">${st.done.length} of ${gp.attendees.length} done</span></div>`;
    }
    if (st.type === "nominate") {
      const left = stage.per_person - st.yours.length;
      const done = st.done.includes(me);
      return `<p class="glead">${stage.per_person === 1 ? "Suggest one movie" : `Suggest up to ${stage.per_person} movies`}${stage.anonymous ? ". It stays secret until everyone's in" : ""}.</p>
        ${st.yours.length ? `<div class="gtiles">${st.yours.map((id) => gtile(id)).join("")}</div>` : ""}
        ${done ? `<p class="muted">You're done suggesting.</p>` : `<div class="search gsearch"><input id="q" placeholder="${left === stage.per_person ? "Search for a movie" : `Search for another (${left} left)`}" autocomplete="off" aria-label="Search for a movie" value="${esc(document.getElementById("q")?.value || "")}"><div class="results" id="results" hidden></div></div>
          ${st.yours.length ? `<button class="pill small" data-finish-nom>I'm done suggesting</button>` : ""}`}
        <div class="gprog">${markers(st.done, "is done")}<span class="muted small">${st.done.length} of ${gp.attendees.length} done</span></div>`;
    }
    if (st.type === "swipe") {
      const queue = st.to_swipe.filter((id) => !(id in st.yours) && !swiped.has(id));
      const doneCount = st.to_swipe.length - queue.length;
      const finished = gp.attendees.filter((a) => st.progress[a].swiped >= st.progress[a].total);
      const progress = markers(finished, "is done swiping") + `<span class="muted small">${finished.length} of ${gp.attendees.length} done swiping</span>`;
      if (!queue.length) return `<p class="glead">You've swiped on everything.</p><div class="gprog">${progress}</div>`;
      const id = queue[0], m = nomById(id)?.movie || {};
      return `<div class="deck">
          ${queue[1] ? `<div class="swipe-card ghost" aria-hidden="true">${poster(queue[1], "sposter")}</div>` : ""}
          <article class="swipe-card" id="swipecard" data-id="${id}" tabindex="0" aria-label="${esc(m.title || "Movie")}. Swipe right for yes, left for no.">
            ${poster(id, "sposter")}
            <div class="sbody"><h3 class="t">${esc(m.title || "Loading…")}</h3><p class="meta">${esc(metaOf(m))}</p>${m.overview ? `<p class="ov">${esc(m.overview)}</p>` : ""}
            ${m.trailer_url ? `<a class="link" href="${esc(m.trailer_url)}" target="_blank" rel="noopener">Watch trailer</a>` : ""}</div>
            <span class="stamp-yes" aria-hidden="true">Yes</span><span class="stamp-no" aria-hidden="true">Nope</span>
          </article>
        </div>
        <div class="swipe-actions"><button class="pill big" data-swipe="no" aria-label="No">✕ Nope</button><span class="mono muted">${doneCount + 1} of ${st.to_swipe.length}</span><button class="pill big primary" data-swipe="yes" aria-label="Yes">♥ Yes</button></div>
        <div class="gprog">${progress}</div>`;
    }
    if (st.type === "eliminate") {
      const mine = st.turn === me;
      const order = st.order.map((pid) => `<span class="turn ${pid === st.turn ? "now" : ""}">${esc(pid === me ? "You" : nameOf(pid))}</span>`).join("");
      return `<p class="glead">${mine ? "Your turn. Cut the movie you least want to watch." : `${esc(nameOf(st.turn))}'s turn to cut a movie.`}</p>
        <div class="turns" aria-label="Turn order, round ${st.round}">${order}</div>
        <div class="gtiles">${gp.candidates.map((id) => gtile(id, mine ? `<button class="pill small" data-cut="${id}">Cut</button>` : "")).join("")}
        ${st.cuts.map((c) => gtile(c.nomination_id, `<span class="muted small">Cut${c.pid ? " by " + esc(c.pid === me ? "you" : nameOf(c.pid)) : ""}</span>`, "cut")).join("")}</div>`;
    }
    if (st.type === "veto") {
      const prog = `<div class="gprog">${markers(st.submitted, "turned in a slip")}<span class="muted small">${st.submitted.length} of ${gp.attendees.length} slips in</span></div>`;
      if (st.yours) return `<p class="glead">Your slip is in${st.yours.nomination_id ? `: you vetoed <em>${esc(titleOf(st.yours.nomination_id))}</em>` : ": blank"}.</p>${prog}`;
      return `<p class="glead">Veto one movie, or turn in a blank slip.${stage.vetoers_lose_vote ? " If you veto, you sit out the vote." : ""}</p>
        <div class="slip" role="radiogroup" aria-label="Veto slip">
          ${gp.candidates.map((id) => `<button class="slip-row ${slip === id ? "on" : ""}" role="radio" aria-checked="${slip === id}" data-slip="${id}">${poster(id, "sthumb")}<span>${esc(titleOf(id))}</span></button>`).join("")}
          ${stage.allow_abstain ? `<button class="slip-row blank ${slip === null ? "on" : ""}" role="radio" aria-checked="${slip === null}" data-slip="">Blank slip (no veto)</button>` : ""}
        </div>
        <button class="pill primary" data-slip-send ${slip === undefined ? "disabled" : ""}>Turn in slip</button>${prog}`;
    }
    if (st.type === "vote") {
      const prog = `<p class="muted small gprog">${st.submitted} of ${st.voters} ballots in. Ballots are secret.</p>`;
      if (!st.you_vote) return `<p class="glead">You used a veto, so you sit this vote out.</p>${prog}`;
      if (st.yours) return `<p class="glead">Your ballot is in: ${st.yours.map((id, i) => `${ordinal(i + 1)} <em>${esc(titleOf(id))}</em>`).join(", ")}.</p>${prog}`;
      const need = Math.min(st.points.length, gp.candidates.length);
      ballot = ballot.filter((id) => gp.candidates.includes(id)).slice(0, need);
      return `<p class="glead">Tap movies in order of preference: ${st.points.slice(0, need).map((p, i) => `${ordinal(i + 1)} choice ${pts(p)}`).join(", ")}.</p>
        <div class="gtiles">${gp.candidates.map((id) => {
          const r = ballot.indexOf(id);
          return gtile(id, `<button class="pill small ${r >= 0 ? "on" : ""}" data-rank="${id}" aria-pressed="${r >= 0}">${r >= 0 ? `${ordinal(r + 1)}, ${pts(st.points[r])}` : "Rank"}</button>`, r >= 0 ? "ranked" : "");
        }).join("")}</div>
        <button class="pill primary" data-ballot-send ${ballot.length < need ? "disabled" : ""}>Turn in ballot</button>${prog}`;
    }
    if (st.type === "runoff") {
      const prog = `<p class="muted small gprog">${st.submitted} of ${st.voters} tie-breaking votes in.</p>`;
      const head = `<p class="glead">${st.tied.map((id) => `<em>${esc(titleOf(id))}</em>`).join(" and ")} are tied. ${esc(st.label)}.</p>`;
      if (!st.you_vote) return head + `<p class="muted">You're not voting in this tiebreak.</p>` + prog;
      if (st.yours) return head + `<p>You chose <em>${esc(titleOf(st.yours))}</em>.</p>` + prog;
      return head + `<div class="gtiles">${st.tied.map((id) => gtile(id, `<button class="pill small ${runoffChoice === id ? "on" : ""}" data-runoff="${id}">${runoffChoice === id ? "✓ Chosen" : "Choose"}</button>`)).join("")}</div>
        <button class="pill primary" data-runoff-send ${runoffChoice ? "" : "disabled"}>Turn in vote</button>${prog}`;
    }
    return "";
  }

  function doSwipe(like) {
    const card = document.getElementById("swipecard");
    if (!card) return;
    navigator.vibrate?.(12);
    const id = card.dataset.id;
    swiped.set(id, like);
    card.style.transition = "transform 200ms ease-in";
    card.style.transform = `translateX(${like ? 130 : -130}%) rotate(${like ? 18 : -18}deg)`;
    card.dataset.lean = like ? "yes" : "no";
    setTimeout(render, 190);
    send([{ op: "swipe", params: { swipes: [{ nomination_id: id, like }] } }]).then((ok) => { if (!ok) { swiped.delete(id); render(); } });
  }

  // A party's What folder: the movies in the pot. No votes here; swiping decides. When it's done, the pick leads.
  function partyWhat() {
    const f = doc.fields, gp = f.process;
    const pick = gp?.result?.nomination_id || f.decision?.nomination_id || null;
    const inPot = (gp?.status === "running" ? gp.candidates : f.nominations.map((x) => x.id)).filter((id) => id !== pick);
    const tile = (id) => {
      const mv = nomById(id)?.movie || {}, isOpen = open.has(id);
      return `<article class="tile sugg pot ${isOpen ? "is-open" : ""}">${poster(id, "poster")}
        <button class="open" data-open="${id}" aria-expanded="${isOpen}"><span class="t">${esc(titleOf(id))}</span><span class="meta">${esc(metaOf(mv))}</span></button>
        <span class="chev" aria-hidden="true">${isOpen ? "–" : "+"}</span>
        ${isOpen ? `<div class="detail">${movieFacts(mv)}</div>` : ""}
      </article>`;
    };
    const m = pick ? nomById(pick)?.movie || {} : null;
    return `${pick ? `<p class="section-label">The pick</p>
      <div class="leaders"><article class="tile leader" aria-label="${esc(m.title || "Movie")}">
        ${poster(pick, "poster")}
        <div class="lhead"><h3 class="t">${esc(m.title || titleOf(pick))}</h3><p class="meta">${esc(metaOf(m))}</p>${gp?.result ? `<p class="muted small">${esc(howSentence(gp.result.how))}</p>` : ""}</div>
        <div class="ov full">${movieFacts(m)}</div>
      </article></div>` : ""}
      <p class="section-label">${pick ? "Also in the pot" : "In the pot"}</p>
      ${inPot.length ? `<div class="tiles">${inPot.map(tile).join("")}</div>`
        : `<p class="empty">${pick ? "Nothing else." : gp?.stages?.[0]?.anonymous ? "Suggestions are secret until everyone's in." : "No movies yet. Everyone adds theirs on their phone."}</p>`}`;
  }

  function guidedWhat() {
    const gp = doc.fields.process;
    const ids = gp.candidates;
    return `<p class="section-label">Being picked with ${esc(gp.name)}</p>
      ${ids.length ? `<div class="tiles">${ids.map((id) => `<article class="tile sugg">${poster(id, "poster")}<span class="open"><span class="t">${esc(titleOf(id))}</span><span class="meta">${esc(metaOf(nomById(id)?.movie || {}))}</span></span></article>`).join("")}</div>`
        : `<p class="empty">${gp.stages[gp.current]?.anonymous ? "Suggestions are secret until everyone's in." : "No movies in yet."}</p>`}`;
  }

  // ---------- phone wizard (/gp/<id>/<step>) ----------
  // One task per screen. The step comes from the board's state, and the URL always names it, so a
  // refresh or a reopened link lands on the right screen. Phones move on together via live updates.
  let cutChoice = null;
  const partyUrl = () => `${boot.origin}${wizardBase}`;
  const boardUrl = () => boardPage + (token ? `?p=${encodeURIComponent(token)}` : "");

  function wzQueue(gp) {
    const st = gp.step;
    return st?.type === "swipe" ? st.to_swipe.filter((id) => !(id in st.yours) && !swiped.has(id)) : [];
  }

  function wzStep() {
    const gp = doc.fields.process, me = meId();
    if (!gp) return "none";
    if (gp.status === "done") return "result";
    if (!me) return (gp.can_join ?? gp.status === "lobby") ? "join" : "join-late";
    if (gp.status === "lobby") {
      const st = gp.step; // the pot is open while people arrive
      return gp.you.taking_part && st?.per_person && st.yours.length < st.per_person && !st.done?.includes(me) ? "suggest" : "lobby";
    }
    if (!gp.you.taking_part) return "watch";
    const st = gp.step;
    switch (st?.type) {
      case "nominate": return st.done.includes(me) ? "wait" : "suggest";
      case "swipe": return wzQueue(gp).length ? "swipe" : "wait";
      case "eliminate": return st.turn === me ? "cut" : "wait";
      case "veto": return st.yours ? "wait" : "veto";
      case "vote": return st.you_vote && !st.yours ? "vote" : "wait";
      case "runoff": return st.you_vote && !st.yours ? "tiebreak" : "wait";
    }
    return "wait";
  }

  function wzProgress(gp, step) {
    if (!gp) return { pct: 0, label: "" };
    if (step === "join") return { pct: 4, label: "Getting everyone in" };
    if (gp.status === "lobby") return step === "suggest" ? { pct: 12, label: `Step 1 of ${gp.stages.length}: ${gp.stages[0].label}` } : { pct: 30, label: "Waiting for everyone" };
    if (gp.status === "done") return { pct: 100, label: "Picked" };
    const n = gp.stages.length, acted = step === "wait" ? 1 : 0.35;
    const label = gp.step?.type === "runoff" ? "Tiebreak" : gp.stages[gp.current].label;
    return { pct: Math.round(((gp.current + acted) / n) * 100), label: `Step ${gp.current + 1} of ${n}: ${label}` };
  }

  const wzPeople = (ids, { host, counts, per } = {}) => `<ul class="wz-people">${ids.map((pid) => {
    const c = counts ? counts[pid] || 0 : null;
    return `<li><span class="pm on" style="--c:${colorOf(pid)}" aria-hidden="true">${esc(initials()[pid])}</span><span>${esc(nameOf(pid))}${pid === meId() ? " (you)" : ""}${host && pid === host ? ' <span class="muted">(host)</span>' : ""}</span>${per ? `<span class="mono small ${c >= per ? "" : "muted"}">${c >= per ? "movies in" : `${c} of ${per}`}</span>` : ""}</li>`;
  }).join("")}</ul>`;

  function wzRow(id, { attr = "", on = false, right = "", cls = "", role = "" } = {}) {
    const m = nomById(id)?.movie || {};
    const tag = attr ? "button" : "div";
    return `<${tag} class="wz-row ${on ? "on" : ""} ${cls}" ${attr} ${role ? `role="${role}" aria-checked="${on}"` : ""}>${poster(id, "wz-thumb")}<span class="wz-rt"><span class="t">${esc(m.title || "Loading…")}</span><span class="meta">${esc(metaOf(m))}</span></span>${right}</${tag}>`;
  }

  const SCREENS = {
    none: () => ({
      main: `<h1 class="wz-h">There's no movie party on this board yet.</h1><p class="wz-p">Start one, then send the link to everyone who's watching.</p>`,
      bar: `<a class="pill primary big" href="/start">Start a movie party</a><a class="pill big" href="${boardUrl()}">Open the board</a>`,
    }),

    join: (gp) => {
      const host = gp.started_by ? nameOf(gp.started_by) : null;
      return {
        main: `<p class="wz-kicker">${esc(gp.name)}</p>
          <h1 class="wz-h">${host ? `${esc(host)} invited you to pick a movie.` : "You're invited to pick a movie."}</h1>
          <p class="wz-p">${gp.stages[0]?.exact ? `Add your name, then add ${gp.stages[0].per_person} movies to the pot. Once everyone's in, you all swipe yes or no on each other's.` : esc(boot.presets?.[gp.preset]?.blurb || gp.rules.split("\n")[0])}</p>
          <form id="wzjoin" class="wz-form"><label for="wzname">Your name</label><input id="wzname" name="name" required maxlength="60" autocomplete="given-name" enterkeyhint="go" placeholder="Your name"></form>
          ${gp.attendees.length ? `<p class="wz-sub">Here so far</p>${wzPeople(gp.attendees, { host: gp.started_by })}` : ""}`,
        bar: `<button class="pill primary big" type="submit" form="wzjoin">${gp.stages[0]?.exact ? `Next: add my ${gp.stages[0].per_person} movies` : "Join the party"}</button>`,
      };
    },

    "join-late": (gp) => ({
      main: `<p class="wz-kicker">${esc(gp.name)}</p><h1 class="wz-h">${gp.status === "done" ? "This party already picked its movie." : "This party is already swiping."}</h1>
        <p class="wz-p">Everyone's movies were in before you got here. Join to follow along, or <a href="/gp/${esc(doc.path || "swipe-match")}">start a new party</a>.</p>
        <form id="wzjoin" class="wz-form"><label for="wzname">Your name</label><input id="wzname" name="name" required maxlength="60" autocomplete="given-name" enterkeyhint="go" placeholder="Your name"></form>`,
      bar: `<button class="pill primary big" type="submit" form="wzjoin">Join to watch</button>`,
    }),

    lobby: (gp, me) => {
      const isHost = gp.started_by === me, n = gp.attendees.length;
      const host = gp.started_by ? nameOf(gp.started_by) : "the host";
      return {
        main: `<p class="wz-kicker">${esc(gp.name)}</p><h1 class="wz-h">${gp.step?.per_person && gp.step.yours.length ? "Your movies are in the pot." : "Who's here?"}</h1>
          ${n < (gp.min_people || 1)
            ? `<p class="wz-p">Now send the party link to whoever you're watching with. Swiping needs at least ${gp.min_people} people, so it starts once someone joins.</p>`
            : gp.step?.per_person ? `<p class="wz-p">Once everyone's added theirs, ${isHost ? "start the swiping" : `${esc(host)} starts the swiping`}.</p>` : ""}
          ${wzPeople(gp.attendees, { host: gp.started_by, counts: gp.step?.counts, per: gp.step?.per_person })}
          <div class="wz-share">
            <p>Send this link to everyone at the party. They tap it, add their name, and they're in.</p>
            <input readonly value="${esc(partyUrl())}" aria-label="Party link" data-copy>
            <div class="wz-share-actions"><button class="pill" data-wz-share>Share link</button><button class="pill" data-wz-copy>Copy</button></div>
          </div>
          <details class="wz-rules"><summary>How ${esc(gp.name)} works</summary><ol>${gp.rules.split("\n").map((r) => `<li>${esc(r)}</li>`).join("")}</ol></details>`,
        bar: n < (gp.min_people || 1)
          ? `<button class="pill primary big" data-wz-share>Send the party link</button>`
          : isHost
            ? `<button class="pill primary big" data-wz-begin>${n > 1 ? (gp.step?.per_person ? `Start swiping with ${n}` : `Everyone's here, start with ${n}`) : "Start (just you so far)"}</button>`
            : `<p class="wz-note">Waiting for ${esc(host)} to start. <button class="link" data-wz-begin>Everyone's here? Start now</button></p>`,
      };
    },

    suggest: (gp, me) => {
      const lobby = gp.status === "lobby";
      const stage = lobby ? gp.stages[0] : gp.stages[gp.current], st = gp.step, n = stage.per_person, have = st.yours.length;
      if (stage.exact) {
        return {
          main: `<h1 class="wz-h">${have ? `Add ${n - have} more to the pot` : `Add ${n} movies to the pot`}</h1>
            <p class="wz-p">Search, then tap a movie to add it. Next, everyone swipes yes or no on everyone else's.</p>
            <div class="search wz-search"><input id="q" type="search" placeholder="Search movies" autocomplete="off" enterkeyhint="search" aria-label="Search movies" value="${esc(document.getElementById("q")?.value || "")}"><div class="results" id="results" hidden></div></div>
            ${have ? `<p class="wz-sub">In the pot (${have} of ${n})</p><div class="wz-list">${st.yours.map((id) => wzRow(id)).join("")}</div>` : ""}`,
          bar: `<p class="wz-note">${have ? `${n - have} more to go.` : `Pick ${n} you'd be happy to watch.`}</p>`,
        };
      }
      return {
        main: `<h1 class="wz-h">${n === 1 ? "Suggest a movie" : `Suggest up to ${n} movies`}</h1>
          <p class="wz-p">${stage.anonymous ? "It's secret: nobody sees who suggested what." : "Search, then tap a movie to add it."}</p>
          <div class="search wz-search"><input id="q" type="search" placeholder="Search movies" autocomplete="off" enterkeyhint="search" aria-label="Search movies" value="${esc(document.getElementById("q")?.value || "")}"><div class="results" id="results" hidden></div></div>
          ${have ? `<p class="wz-sub">Your picks (${have} of ${n})</p><div class="wz-list">${st.yours.map((id) => wzRow(id)).join("")}</div>` : ""}`,
        bar: have ? `<button class="pill primary big" data-finish-nom>I'm done${n > 1 ? ` (${have} of ${n})` : ""}</button>` : `<p class="wz-note">Add ${n === 1 ? "your movie" : "at least one movie"} to continue.</p>`,
      };
    },

    swipe: (gp) => {
      const queue = wzQueue(gp), st = gp.step, id = queue[0], m = nomById(id)?.movie || {};
      return {
        main: `<div class="deck wz-deck">
            ${queue[1] ? `<div class="swipe-card ghost" aria-hidden="true">${poster(queue[1], "sposter")}</div>` : ""}
            <article class="swipe-card" id="swipecard" data-id="${id}" tabindex="0" aria-label="${esc(m.title || "Movie")}. Swipe right for yes, left for no.">
              ${poster(id, "sposter")}
              <div class="sbody"><h2 class="t">${esc(m.title || "Loading…")}</h2><p class="meta">${esc(metaOf(m))}</p>${m.overview ? `<p class="ov">${esc(m.overview)}</p>` : ""}
              ${m.trailer_url ? `<a class="link" href="${esc(m.trailer_url)}" target="_blank" rel="noopener">Watch trailer</a>` : ""}</div>
              <span class="stamp-yes" aria-hidden="true">Yes</span><span class="stamp-no" aria-hidden="true">Nope</span>
            </article>
          </div>
          ${queue.length === st.to_swipe.length && gp.stages[gp.current].skip_own ? `<p class="wz-p small center">Swipe on everyone else's. Your own movies already count as a yes.</p>` : ""}`,
        bar: `<button class="wz-round no" data-swipe="no" aria-label="No">✕</button><span class="mono muted">${st.to_swipe.length - queue.length + 1} of ${st.to_swipe.length}</span><button class="wz-round yes" data-swipe="yes" aria-label="Yes">♥</button>`,
      };
    },

    cut: (gp) => {
      const st = gp.step;
      if (cutChoice && !gp.candidates.includes(cutChoice)) cutChoice = null;
      return {
        main: `<h1 class="wz-h">Your turn: cut one</h1><p class="wz-p">Round ${st.round}. Tap the movie you least want to watch.</p>
          <div class="wz-list" role="radiogroup" aria-label="Movies still in">${gp.candidates.map((id) => wzRow(id, { attr: `data-wz-pick="${id}"`, on: cutChoice === id, role: "radio" })).join("")}</div>
          ${st.cuts.length ? `<p class="wz-sub">Already cut</p><div class="wz-list">${st.cuts.map((c) => wzRow(c.nomination_id, { cls: "cut", right: c.pid ? `<span class="muted small">${esc(c.pid === meId() ? "you" : nameOf(c.pid))}</span>` : "" })).join("")}</div>` : ""}`,
        bar: `<button class="pill primary big" data-wz-cut ${cutChoice ? "" : "disabled"}>${cutChoice ? `Cut ${esc(titleOf(cutChoice))}` : "Pick one to cut"}</button>`,
      };
    },

    veto: (gp) => {
      const stage = gp.stages[gp.current];
      return {
        main: `<h1 class="wz-h">Your secret veto</h1><p class="wz-p">Veto one movie, or turn in a blank slip.${stage.vetoers_lose_vote ? " If you veto, you sit out the vote." : ""}</p>
          <div class="wz-list" role="radiogroup" aria-label="Veto slip">${gp.candidates.map((id) => wzRow(id, { attr: `data-slip="${id}"`, on: slip === id, role: "radio" })).join("")}
          ${stage.allow_abstain ? `<button class="wz-row blank ${slip === null ? "on" : ""}" data-slip="" role="radio" aria-checked="${slip === null}"><span class="wz-rt"><span class="t">Blank slip</span><span class="meta">no veto</span></span></button>` : ""}</div>`,
        bar: `<button class="pill primary big" data-slip-send ${slip === undefined ? "disabled" : ""}>${slip ? `Veto ${esc(titleOf(slip))}` : slip === null ? "Turn in a blank slip" : "Choose a movie or a blank slip"}</button>`,
      };
    },

    vote: (gp) => {
      const st = gp.step, need = Math.min(st.points.length, gp.candidates.length);
      ballot = ballot.filter((id) => gp.candidates.includes(id)).slice(0, need);
      return {
        main: `<h1 class="wz-h">${need === 1 ? "Vote for one" : "Rank your favorites"}</h1>
          <p class="wz-p">${need === 1 ? "Your vote is secret." : `Tap in order: ${st.points.slice(0, need).map((pt, i) => `${ordinal(i + 1)} gets ${pts(pt)}`).join(", ")}. Your ballot is secret.`}</p>
          <div class="wz-list">${gp.candidates.map((id) => {
            const r = ballot.indexOf(id);
            return wzRow(id, { attr: `data-rank="${id}" aria-pressed="${r >= 0}"`, on: r >= 0, right: r >= 0 ? `<span class="badge">${ordinal(r + 1)}</span>` : "" });
          }).join("")}</div>`,
        bar: `<button class="pill primary big" data-ballot-send ${ballot.length < need ? "disabled" : ""}>${ballot.length < need ? `Pick ${need - ballot.length} more` : "Turn in ballot"}</button>`,
      };
    },

    tiebreak: (gp) => {
      const st = gp.step;
      return {
        main: `<h1 class="wz-h">Break the tie</h1><p class="wz-p">${st.tied.map((id) => `<em>${esc(titleOf(id))}</em>`).join(" and ")} are tied. ${esc(st.label)}: pick one.</p>
          <div class="wz-list" role="radiogroup">${st.tied.map((id) => wzRow(id, { attr: `data-runoff="${id}"`, on: runoffChoice === id, role: "radio" })).join("")}</div>`,
        bar: `<button class="pill primary big" data-runoff-send ${runoffChoice ? "" : "disabled"}>${runoffChoice ? `Vote for ${esc(titleOf(runoffChoice))}` : "Pick one"}</button>`,
      };
    },

    wait: (gp, me) => {
      const st = gp.step, w = guideWaiting(gp);
      const heads = {
        nominate: [gp.stages[gp.current]?.exact ? "Your movies are in the pot." : "Your picks are in.", st?.done],
        swipe: ["Done swiping.", gp.attendees.filter((a) => st?.progress?.[a] && st.progress[a].swiped >= st.progress[a].total)],
        veto: ["Your slip is in.", st?.submitted],
        vote: [st?.you_vote ? "Your ballot is in." : "You sit this vote out.", null],
        runoff: ["Tiebreak underway.", null],
        eliminate: [`${st?.turn === me ? "Your" : esc(nameOf(st?.turn)) + "'s"} turn to cut.`, null],
      }[st?.type] || ["Hang tight.", null];
      return {
        main: `<div class="wz-wait"><span class="wz-pop" aria-hidden="true">&#x1F37F;</span><h1 class="wz-h">${heads[0]}</h1><p class="wz-p">${esc(w || "Moving on…")}</p>
          ${heads[1] ? `<div class="wz-markers">${markers(heads[1], "is done")}</div>` : ""}</div>
          ${st?.type === "eliminate" ? `<p class="wz-sub">Still in</p><div class="wz-list">${gp.candidates.map((id) => wzRow(id)).join("")}</div>
            ${st.cuts.length ? `<p class="wz-sub">Cut</p><div class="wz-list">${st.cuts.map((c) => wzRow(c.nomination_id, { cls: "cut", right: c.pid ? `<span class="muted small">${esc(c.pid === me ? "you" : nameOf(c.pid))}</span>` : "" })).join("")}</div>` : ""}` : ""}`,
        bar: `<a class="pill big" href="${boardUrl()}">See the board</a>`,
      };
    },

    watch: (gp) => ({
      main: `<div class="wz-wait"><span class="wz-pop" aria-hidden="true">&#x1F37F;</span><h1 class="wz-h">You're watching this one.</h1>
        <p class="wz-p">It started before you joined. ${esc(guideWaiting(gp) || "")}</p></div>
        ${gp.candidates.length ? `<p class="wz-sub">Still in</p><div class="wz-list">${gp.candidates.map((id) => wzRow(id)).join("")}</div>` : ""}`,
      bar: `<a class="pill big" href="${boardUrl()}">See the board</a>`,
    }),

    result: (gp) => {
      const r = gp.result, m = r ? nomById(r.nomination_id)?.movie || {} : {};
      return {
        main: r
          ? `<div class="wz-result">${poster(r.nomination_id, "wz-hero")}<p class="wz-kicker">Tonight you're watching</p><h1 class="wz-h big"><em>${esc(m.title || titleOf(r.nomination_id))}</em></h1>
              <p class="meta mono">${esc(metaOf(m))}</p><p class="wz-p">${esc(howSentence(r.how))}</p></div>
              ${gp.history.length ? `<details class="wz-rules"><summary>How it went</summary><ul>${gp.history.map((h) => `<li>${historyLine(h)}</li>`).join("")}</ul></details>` : ""}`
          : `<h1 class="wz-h">No pick this time.</h1><p class="wz-p">${esc(gp.history.at(-1)?.text || "")}</p>`,
        bar: `${m.trailer_url ? `<a class="pill primary big" href="${esc(m.trailer_url)}" target="_blank" rel="noopener">Watch the trailer</a>` : ""}<a class="pill big" href="${boardUrl()}">See the board</a>`,
      };
    },
  };

  function renderWizard() {
    const gp = doc.fields.process, me = meId();
    const step = wzStep();
    // The host's place while friends arrive is the board: their movies in the pot, the people, Start.
    if (partyBoard() && step === "lobby" && me && gp.started_by === me) { location.replace(boardUrl()); return; }
    const target = `${wizardBase}/${step}` + (token ? `?p=${encodeURIComponent(token)}` : "");
    if (location.pathname + location.search !== target) history.replaceState(null, "", target);
    const focusId = document.activeElement?.id;
    const scr = (SCREENS[step] || SCREENS.none)(gp, me);
    const prog = wzProgress(gp, step);
    app.innerHTML = `<div class="wz" data-step="${step}">
      <header class="wz-top"><a class="wordmark" href="${boardUrl()}">MovieBunch <span aria-hidden="true">&#x1F37F;</span></a><span class="live ${live ? "on" : ""}" id="live" role="status" title="${live ? "Live updates on" : "Connecting"}">${live ? "Live" : "Connecting"}</span></header>
      ${gp ? `<div class="wz-prog"><div class="wz-bar-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${prog.pct}" aria-label="${esc(prog.label)}"><i style="width:${prog.pct}%"></i></div><p class="wz-steplabel">${esc(prog.label)}</p></div>` : ""}
      <main class="wz-main">${scr.main}</main>
      <footer class="wz-actions">${scr.bar}</footer>
    </div>`;
    if (focusId) {
      const el = document.getElementById(focusId);
      if (el) { el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); }
    }
    wire();
    wireWizard();
  }

  function wireWizard() {
    const on = (sel, fn) => app.querySelectorAll(sel).forEach((el) => el.addEventListener("click", () => fn(el)));
    document.getElementById("wzjoin")?.addEventListener("submit", (e) => { e.preventDefault(); send([{ op: "join", params: { name: new FormData(e.target).get("name") } }]); });
    on("[data-wz-begin]", () => send([{ op: "begin_guided_pick", params: {} }]));
    on("[data-wz-copy]", () => navigator.clipboard?.writeText(partyUrl()).then(() => toast("Link copied"), () => toast(partyUrl())));
    on("[data-wz-share]", async () => {
      const first = doc.fields.process?.stages?.[0];
      const data = { title: "Movie party", text: first?.exact ? `Pick a movie with me: add ${first.per_person} to the pot, then we swipe.` : `Help pick tonight's movie (${doc.fields.process?.name || "MovieBunch"}):`, url: partyUrl() };
      if (navigator.share) { try { await navigator.share(data); } catch {} }
      else navigator.clipboard?.writeText(partyUrl()).then(() => toast("Link copied"), () => toast(partyUrl()));
    });
    on("[data-wz-pick]", (b) => { cutChoice = b.dataset.wzPick; render(); });
    on("[data-wz-cut]", async () => { if (cutChoice && (await send([{ op: "eliminate", params: { nomination_id: cutChoice } }]))) cutChoice = null; });
  }

  // ---------- render ----------
  function render() {
    return wizard ? renderWizard() : renderBoard();
  }

  function renderBoard() {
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
          ${movieFacts(m)}
          <p class="muted" style="font-size:13px">Suggested by ${esc(name(x.by))}</p>
          <div class="actions">
            ${me ? `<button class="link" data-pickmovie="${x.id}">Pick for the night</button>` : ""}
            ${me && x.by === me ? `<button class="link" data-withdraw="${x.id}">Remove</button>` : ""}
          </div>
        </div>` : ""}
      </article>`;
    };

    app.innerHTML = `
<header class="top wrap">
  <div class="bar">
    <a class="wordmark" href="/">MovieBunch <span aria-hidden="true">&#x1F37F;</span></a>
    <div class="right">
      <span class="live ${live ? "on" : ""}" id="live" role="status" title="${live ? "Live updates on" : "Connecting"}">${live ? "Live" : "Connecting"}</span>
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
  ${me ? "" : `<form class="join" id="join"><span>${partyBoard() ? "Join to add your movies to the pot." : "Join to add your nights and votes."}</span><input name="name" placeholder="Your name" required maxlength="60" autocomplete="given-name" aria-label="Your name"><button class="pill primary">Join</button></form>`}
  ${drawer ? `<div class="panel">
    ${partyBoard()
      ? `<label>Party link. Send it to your friends: they add their name and ${doc.fields.process?.stages?.[0]?.per_person || 2} movies, then you all swipe.<input readonly value="${esc(partyUrl())}" data-copy></label>
    <div class="wz-share-actions"><button class="pill small" data-wz-share>Share link</button><button class="pill small" data-wz-copy>Copy</button></div>`
      : `<label>Link for friends. Each person joins with their name.<input readonly value="${esc(boot.shareUrl)}" data-copy></label>`}
    ${me ? `<label>Your personal link. Paste it into Claude or ChatGPT to make changes by chatting.<input readonly value="${esc(boot.shareUrl + "?p=" + token)}" data-copy></label>
    <p class="muted" style="margin:0;font-size:13px">Connect your AI once by adding <code>${esc(boot.origin)}/mcp</code> as a custom connector.</p>` : ""}
  </div>` : ""}
</div>

${guidePanel()}

${partyBoard() ? "" : `<nav class="tabs wrap" aria-label="Sections">
  <a class="pill small" href="#when">When</a>
  <a class="pill small" href="#what">What</a>
  <a class="pill small" href="#notes">Notes</a>
  <a class="pill small" href="#activity">Activity</a>
</nav>`}

<div class="board wrap ${partyBoard() ? "party" : ""}">
  ${partyBoard() ? "" : `<section class="folder when" id="when" aria-labelledby="h-when">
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
  </section>`}

  <section class="folder what" id="what" aria-labelledby="h-what">
    <div class="tab"><h2 id="h-what">What</h2><span class="count">${f.nominations.length}</span></div>
    ${partyBoard() ? partyWhat() : f.process?.status === "running" ? guidedWhat() : `    ${leaders.length ? `<p class="section-label">${st.pickedId ? "The pick" : leaders.length > 1 ? "Tied for the lead" : "Current leader"}</p>
    <div class="leaders">${leaders.map(leaderCard).join("")}</div>` : ""}
    <p class="section-label">${leaders.length ? "Suggested" : "Suggested movies"}</p>
    ${me ? `<div class="add" style="margin:0 0 12px">${adding.movie
      ? `<div class="search"><input id="q" placeholder="Search for a movie to suggest" autocomplete="off" value="${esc(searchVal)}" aria-label="Search for a movie"><div class="results" id="results" hidden></div></div>`
      : `<button class="pill small" data-adding="movie">+ Suggest a movie</button>`}</div>` : ""}
    <div class="tiles">
      ${suggestions.map(suggestionTile).join("") || `<p class="empty">${f.nominations.length ? "Nothing else suggested yet." : "No movies yet. Suggest one, or tell your AI your top five."}</p>`}
    </div>
    ${SHOW_BOARD_GUIDED_ENTRY && me && !f.process ? `<div class="add"><button class="link" data-setup>Use a guided pick…</button></div>` : ""}`}
  </section>

  ${partyBoard() ? "" : `<div class="stack">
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
  </div>`}
</div>`;

    if (focusId) {
      const el = document.getElementById(focusId);
      if (el) { el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); }
    }
    wire();
    wireWizard();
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
    app.querySelectorAll("[data-open-invite]").forEach((b) => b.addEventListener("click", () => { drawer = true; render(); window.scrollTo({ top: 0, behavior: "smooth" }); }));

    // Guided picks
    on("[data-setup]", () => { setup = true; render(); document.querySelector(".gpanel")?.scrollIntoView({ block: "start", behavior: "smooth" }); });
    on("[data-setup-close]", () => { setup = false; render(); });
    on("[data-preset]", (b) => { setupOpts.preset = b.dataset.preset; render(); });
    document.getElementById("perperson")?.addEventListener("change", (e) => { setupOpts.per_person = Math.max(1, Math.min(10, Number(e.target.value) || 5)); render(); });
    on("[data-setup-start]", async () => {
      const params = { preset: setupOpts.preset, lobby: true };
      if (setupOpts.preset === "swipe") {
        params.stages = boot.presets.swipe.stages.map((s) => (s.type === "nominate" ? { ...s, per_person: setupOpts.per_person } : s));
        params.rules = presetRules("swipe");
      }
      // Open the lobby, then go to the phone view, where the host shares the party link.
      if (await send([{ op: "start_guided_pick", params }])) location.href = `${wizardBase}${token ? `?p=${encodeURIComponent(token)}` : ""}`;
    });
    on("[data-rules]", () => { rulesOpen = !rulesOpen; render(); });
    on("[data-advance]", () => { if (confirm("Move on without the people who haven't acted yet?")) send([{ op: "advance_guided_pick", params: {} }]); });
    on("[data-endguide]", () => {
      const open = ["running", "lobby"].includes(doc.fields.process?.status);
      if (!open || confirm("End the guided pick for everyone?")) send([{ op: "end_guided_pick", params: {} }]);
    });
    on("[data-finish-nom]", () => send([{ op: "finish_nominating", params: {} }]));
    on("[data-swipe]", (b) => doSwipe(b.dataset.swipe === "yes"));
    on("[data-cut]", (b) => send([{ op: "eliminate", params: { nomination_id: b.dataset.cut } }]));
    on("[data-slip]", (b) => { slip = b.dataset.slip || null; render(); });
    on("[data-slip-send]", async () => { if (await send([{ op: "veto", params: slip ? { nomination_id: slip } : { abstain: true } }])) slip = undefined; });
    on("[data-rank]", (b) => { const id = b.dataset.rank; ballot = ballot.includes(id) ? ballot.filter((x) => x !== id) : [...ballot, id]; render(); });
    on("[data-ballot-send]", async () => { if (await send([{ op: "rank_vote", params: { ranking: ballot } }])) ballot = []; });
    on("[data-runoff]", (b) => { runoffChoice = b.dataset.runoff; render(); });
    on("[data-runoff-send]", async () => { if (await send([{ op: "runoff_vote", params: { nomination_id: runoffChoice } }])) runoffChoice = null; });

    // Swipe card: drag it, or use the buttons / arrow keys.
    const card = document.getElementById("swipecard");
    if (card) {
      let x0 = null, dx = 0;
      card.addEventListener("pointerdown", (e) => {
        if (e.target.closest("a,button")) return;
        x0 = e.clientX; dx = 0; dragging = true;
        card.setPointerCapture(e.pointerId);
        card.classList.add("drag");
      });
      card.addEventListener("pointermove", (e) => {
        if (x0 === null) return;
        dx = e.clientX - x0;
        card.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`;
        card.dataset.lean = dx > 40 ? "yes" : dx < -40 ? "no" : "";
      });
      const end = () => {
        if (x0 === null) return;
        x0 = null; dragging = false;
        card.classList.remove("drag");
        if (pendingDoc) { doc = pendingDoc; pendingDoc = null; }
        if (Math.abs(dx) > 90) doSwipe(dx > 0);
        else { card.style.transform = ""; card.dataset.lean = ""; }
      };
      card.addEventListener("pointerup", end);
      card.addEventListener("pointercancel", end);
    }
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
          q.value = ""; // ready for the next search
          await send([{ op: "nominate", params: { movies: [{ tmdb_id: Number(b.dataset.id) }] } }]);
        }));
      }, 250);
    });
  }

  document.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (!document.getElementById("swipecard")) return;
    if (e.key === "ArrowRight") doSwipe(true);
    if (e.key === "ArrowLeft") doSwipe(false);
  });

  render();
  connect();
  // Keep relative times fresh, but never while someone is typing.
  setInterval(() => { if (!["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) render(); }, 60000);
}
