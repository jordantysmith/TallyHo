'use strict';

const KEY = 'tallyho.v1';
const MAX_PLAYERS = 16;
const CROWDED = 9; // from this many players, scoreboard and standings switch to compact cards
const CONFETTI_COLORS = ['#7d1f3a', '#1c1416', '#d9a04c'];

const app = document.getElementById('app');

/* ---------- state ---------- */

function defaultState() {
  return {
    screen: 'setup',        // setup | game | history | winner
    players: [],            // {id, name, start, joinedAt}  start = starting score, joinedAt = hand index they joined before
    nextId: 1,
    target: null,
    mode: 'highest',        // highest | lowest
    hands: [],              // {scores: {id: number}, t: epoch ms}
    celebrated: false,      // winner screen already shown & dismissed via "keep playing"
    entry: null,            // {values: {id: string}, active: id}
    addPlayer: null,        // {name, startMode: zero|match|custom, custom: string}
    expanded: null,         // expanded hand index on history screen
    confirmWipe: false,
  };
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultState();
    const s = JSON.parse(raw);
    if (!s || !Array.isArray(s.players) || !Array.isArray(s.hands)) return defaultState();
    // v1 players had no start/joinedAt
    s.players.forEach(p => { p.start = p.start ?? 0; p.joinedAt = p.joinedAt ?? 0; });
    return Object.assign(defaultState(), s);
  } catch {
    return defaultState();
  }
}

let state = load();

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage full/blocked */ }
}
function commit() { save(); render(); }

/* ---------- derived ---------- */

function totals() {
  const t = {};
  state.players.forEach(p => { t[p.id] = p.start; });
  state.hands.forEach(h => {
    for (const id in h.scores) if (id in t) t[id] += h.scores[id];
  });
  return t;
}

function ranked() {
  const t = totals();
  return [...state.players].sort((a, b) =>
    state.mode === 'highest' ? t[b.id] - t[a.id] : t[a.id] - t[b.id]
  );
}

function pct(total, t) {
  if (state.target) return clamp(total / state.target * 100, 0, 100);
  const max = Math.max(0, ...Object.values(t));
  return max > 0 ? clamp(total / max * 100, 0, 100) : 0;
}

function crossed(t) {
  return !!state.target && Object.values(t).some(v => v >= state.target);
}

function lastDelta(p) {
  const last = state.hands[state.hands.length - 1];
  if (!last || !(p.id in last.scores)) return null;
  return last.scores[p.id];
}

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

/* ---------- formatting ---------- */

function esc(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmt(n) { return n < 0 ? '−' + Math.abs(n) : String(n); }

function fmtDelta(n) { return n > 0 ? '+' + n : fmt(n); }

function relTime(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

function handSummary(hand) {
  let best = null;
  for (const p of state.players) {
    if (!(p.id in hand.scores)) continue;
    const d = hand.scores[p.id];
    if (best === null || d > best.d) best = { name: p.name, d };
  }
  if (!best || best.d === 0) return 'all square';
  return `${esc(best.name)} ${fmtDelta(best.d)}`;
}

/* ---------- views ---------- */

function render() {
  const views = { setup: viewSetup, game: viewGame, history: viewHistory, winner: viewWinner };
  app.innerHTML = views[state.screen]();
  if (state.screen === 'winner') spawnConfetti();
  if (state.entry) initEntryScroll();
  if (state.screen === 'setup') {
    const target = app.querySelector('.target-input');
    if (target) target.value = state.target ?? '';
  }
  if (state.addPlayer) {
    const name = app.querySelector('.ap-name-input');
    if (name) name.value = state.addPlayer.name;
    const custom = app.querySelector('.ap-custom-input');
    if (custom) custom.value = state.addPlayer.custom;
  }
}

function viewSetup() {
  const n = state.players.length;
  const canStart = n >= 2;
  return `
<div class="screen">
  <div class="setup-head">
    <div class="setup-title">Tally<span class="accent">Ho!</span></div>
    <div class="setup-sub">Round up the table.</div>
  </div>
  <div class="setup-body">
    <div class="section">
      <div class="section-label">Who's playing? · ${n} of ${MAX_PLAYERS}</div>
      <div class="chips">
        ${state.players.map(p => `
        <div class="chip">${esc(p.name)}<button class="chip-x" data-action="remove-player" data-id="${p.id}" aria-label="Remove ${esc(p.name)}">✕</button></div>`).join('')}
      </div>
      ${n < MAX_PLAYERS ? `
      <div class="add-row">
        <input class="name-input" data-input="name" type="text" maxlength="14" placeholder="Player name…" autocomplete="off" enterkeyhint="done">
        <button class="add-btn" data-action="add-player">+ Add</button>
      </div>` : ''}
    </div>
    <div class="section">
      <div class="section-label">Playing to <span class="opt">· optional</span></div>
      <div class="target-row">
        <span>Target score</span>
        <input class="target-input" data-input="target" type="text" inputmode="numeric" placeholder="—" autocomplete="off">
      </div>
      <div class="mode-toggle">
        <button class="mode-btn ${state.mode === 'highest' ? 'active' : ''}" data-action="set-mode" data-mode="highest">Highest wins ↑</button>
        <button class="mode-btn ${state.mode === 'lowest' ? 'active' : ''}" data-action="set-mode" data-mode="lowest">Lowest wins ↓</button>
      </div>
    </div>
  </div>
  <div class="screen-foot">
    <button class="cta" data-action="start-game" ${canStart ? '' : 'disabled'}>Start Game</button>
  </div>
</div>`;
}

function viewGame() {
  const t = totals();
  const order = ranked();
  const played = state.hands.length;
  const hasLeader = played > 0;
  const sub = state.target
    ? `${state.mode === 'highest' ? 'First to' : 'Lowest wins · to'} ${state.target} · Hand ${Math.max(played, 1)}`
    : `${state.mode === 'lowest' ? 'Lowest wins · ' : ''}Hand ${Math.max(played, 1)}`;

  return `
<div class="screen">
  <div class="board-head">
    <div>
      <div class="board-logo">Tally<span class="accent">Ho!</span></div>
      <div class="board-sub">${sub}</div>
    </div>
    <div class="head-btns">
      <button class="icon-btn" data-action="undo" ${played ? '' : 'disabled'} aria-label="Undo last hand">↩</button>
      <button class="icon-btn" data-action="open-history" aria-label="Hand history">≡</button>
    </div>
  </div>
  <div class="board-list ${state.players.length >= CROWDED ? 'compact' : ''}">
    ${order.map((p, i) => {
      const isLeader = hasLeader && i === 0;
      const last = lastDelta(p);
      const toGo = state.target ? Math.max(0, state.target - t[p.id]) : null;
      const grim = last !== null && last < 0;
      return `
    <div class="player-card ${isLeader ? 'leader' : ''}" data-pid="${p.id}">
      <div class="pc-top">
        <div class="pc-name">${isLeader ? '👑 ' : ''}${esc(p.name)}${grim && !isLeader ? ' 😬' : ''}${isLeader ? '<span class="leader-chip">LEADER</span>' : ''}</div>
        <div class="pc-total" data-total="${t[p.id]}">${fmt(t[p.id])}</div>
      </div>
      <div class="bar"><div class="bar-fill" style="width:${pct(t[p.id], t)}%"></div></div>
      ${played > 0 || state.target ? `
      <div class="pc-foot">
        <span>Last hand <b class="${last !== null && last < 0 ? 'neg' : ''}">${last === null ? '—' : fmtDelta(last)}</b></span>
        ${toGo !== null ? `<span><b>${toGo}</b> to go</span>` : '<span></span>'}
      </div>` : ''}
    </div>`;
    }).join('')}
    ${state.players.length < MAX_PLAYERS ? `
    <button class="add-mid-btn" data-action="open-add-player">＋ Add player mid-game</button>` : ''}
  </div>
  <div class="screen-foot sticky-foot">
    <button class="pill-cta" data-action="open-entry">＋ Add Scores</button>
  </div>
  ${state.entry ? viewEntry() : ''}
  ${state.addPlayer ? viewAddPlayer() : ''}
</div>`;
}

function viewEntry() {
  const e = state.entry;
  const compact = state.players.length >= 6;
  return `
<div class="sheet-dim" data-action="close-entry"></div>
<div class="sheet" role="dialog" aria-label="Enter hand scores">
  <div class="sheet-handle"></div>
  <div class="sheet-head">
    <div class="sheet-title">Hand ${state.hands.length + 1} scores</div>
    <div class="sheet-hint">tap a row, punch it in</div>
  </div>
  <div class="entry-scroll">
  <div class="entry-rows ${compact ? 'compact' : ''}">
    ${state.players.map(p => {
      const raw = e.values[p.id] ?? '';
      const active = e.active === p.id;
      const shown = raw === '' ? '0' : raw === '-' ? '−' : fmt(parseInt(raw, 10) || 0);
      const neg = raw.startsWith('-') && raw !== '';
      const zero = raw === '' || parseInt(raw, 10) === 0;
      return `
    <button class="entry-row ${active ? 'active' : ''}" data-action="entry-row" data-id="${p.id}">
      <span class="er-name">${esc(p.name)}</span>
      <span class="er-value ${neg ? 'neg' : zero && !active ? 'zero' : ''}">${shown}${active ? '<span class="cursor"></span>' : ''}</span>
    </button>`;
    }).join('')}
  </div>
  </div>
  <div class="keypad">
    ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => `<button class="kbtn" data-action="key" data-k="${d}">${d}</button>`).join('')}
    <button class="kbtn sign" data-action="key" data-k="sign">+/−</button>
    <button class="kbtn" data-action="key" data-k="0">0</button>
    <button class="kbtn back" data-action="key" data-k="back">⌫</button>
  </div>
  <button class="save-btn" data-action="save-hand">Save Hand</button>
</div>`;
}

function viewAddPlayer() {
  const ap = state.addPlayer;
  const t = totals();
  const vals = Object.values(t);
  const matchScore = state.mode === 'highest' ? Math.min(...vals) : Math.max(...vals);
  const matchLabel = state.mode === 'highest' ? 'Match the lowest score' : 'Match the highest score';
  const seats = state.players.length + 1;
  const name = ap.name.trim();
  const canConfirm = name.length > 0 && (ap.startMode !== 'custom' || ap.custom !== '');
  return `
<div class="sheet-dim" data-action="close-add-player"></div>
<div class="sheet" role="dialog" aria-label="Add player mid-game">
  <div class="sheet-handle"></div>
  <div class="ap-head">
    <div class="sheet-title">Late to the party? 🎉</div>
    <div class="ap-sub">Add a player any time — ${seats} of ${MAX_PLAYERS} seats taken.</div>
  </div>
  <input class="ap-name-input" data-input="ap-name" type="text" maxlength="14" placeholder="Player name…" autocomplete="off" enterkeyhint="done">
  <div class="section">
    <div class="section-label">Starts with</div>
    <div class="ap-options">
      <button class="ap-option ${ap.startMode === 'zero' ? 'selected' : ''}" data-action="ap-mode" data-mode="zero">
        <span><span class="ap-opt-title">Zero points</span><br><span class="ap-opt-sub">Fresh start — catch up the hard way</span></span>
        <span class="radio"></span>
      </button>
      <button class="ap-option ${ap.startMode === 'match' ? 'selected' : ''}" data-action="ap-mode" data-mode="match">
        <span><span class="ap-opt-title">${matchLabel} · ${fmt(matchScore)}</span><br><span class="ap-opt-sub">Keeps the game fair-ish</span></span>
        <span class="radio"></span>
      </button>
      <button class="ap-option ${ap.startMode === 'custom' ? 'selected' : ''}" data-action="ap-mode" data-mode="custom">
        <span><span class="ap-opt-title">Custom amount</span><br><span class="ap-opt-sub">You negotiate, we tally</span></span>
        ${ap.startMode === 'custom'
          ? '<input class="ap-custom-input" data-input="ap-custom" type="text" inputmode="numeric" placeholder="0" autocomplete="off">'
          : '<span class="radio"></span>'}
      </button>
    </div>
  </div>
  <div class="ap-note">${name ? esc(name) : 'New player'} joins at Hand ${state.hands.length + 1} — earlier hands show "—" in history</div>
  <div class="ap-btns">
    <button class="ap-cancel" data-action="close-add-player">Cancel</button>
    <button class="ap-confirm" data-action="confirm-add-player" ${canConfirm ? '' : 'disabled'}>Deal them in</button>
  </div>
</div>`;
}

function viewWinner() {
  const t = totals();
  const order = ranked();
  const winner = order[0];
  return `
<div class="screen winner-screen">
  <div class="confetti-layer"></div>
  <div class="winner-hero">
    <div class="winner-trophy">🏆</div>
    <div class="winner-brand">TALLYHO!</div>
    <div class="winner-name">${esc(winner.name)} wins!</div>
    <div class="winner-stats">${t[winner.id]} points · ${state.hands.length} hand${state.hands.length === 1 ? '' : 's'} · absolute legend</div>
  </div>
  <div class="standings ${state.players.length >= CROWDED ? 'compact' : ''}">
    ${order.map((p, i) => `
    <div class="standing ${i === 0 ? 'first' : ''}">
      <span class="s-rank">${i + 1}</span>
      <span class="s-name">${esc(p.name)}${i === 0 ? ' 👑' : ''}</span>
      <span class="s-total">${fmt(t[p.id])}</span>
    </div>`).join('')}
  </div>
  <div class="winner-foot">
    <div class="winner-btn-row">
      <button class="ghost-btn" data-action="rematch">Rematch</button>
      <button class="solid-btn" data-action="new-game">New Game</button>
    </div>
    <button class="keep-btn" data-action="keep-playing">Keep playing — scores keep counting →</button>
  </div>
</div>`;
}

function viewHistory() {
  const hands = state.hands;
  const latest = hands.length - 1;
  return `
<div class="screen">
  <div class="hist-head">
    <button class="icon-btn hist-back" data-action="back-to-game" aria-label="Back">←</button>
    <div>
      <div class="hist-title">Hand history</div>
      <div class="hist-sub">${hands.length} hand${hands.length === 1 ? '' : 's'}${state.target ? ` · ${state.mode === 'highest' ? 'First to' : 'Lowest wins · to'} ${state.target}` : ''}</div>
    </div>
  </div>
  <div class="hist-list">
    ${hands.length === 0 ? '<div class="hist-empty">No hands yet — go play some cards.</div>' : ''}
    ${hands.map((hand, i) => {
      const open = state.expanded === i;
      const joiners = state.players.filter(p => p.joinedAt === i && i > 0);
      let meta = i === latest ? relTime(hand.t) : handSummary(hand);
      if (joiners.length) meta += ` · ${esc(joiners[0].name)}'s first hand`;
      const maxDelta = Math.max(...state.players.filter(p => p.id in hand.scores).map(p => hand.scores[p.id]));
      return { i, hand, open, meta, maxDelta };
    }).reverse().map(({ i, hand, open, meta, maxDelta }) => `
    <div class="hand-card ${open ? 'open' : ''}">
      <button class="hand-head" data-action="toggle-hand" data-i="${i}">
        <span class="hand-title">Hand ${i + 1} <span class="hand-meta">· ${meta}</span></span>
        <span class="hand-caret">${open ? '⌃' : '⌄'}</span>
      </button>
      ${open ? `
      <div class="hand-grid">
        ${state.players.map(p => {
          if (!(p.id in hand.scores)) {
            return `<div class="hand-cell"><span>${esc(p.name)}</span><b class="absent">—</b></div>`;
          }
          const d = hand.scores[p.id];
          const isNew = p.joinedAt === i && i > 0;
          const cls = d < 0 ? 'neg' : d > 0 && d === maxDelta ? 'pos-top' : '';
          return `<div class="hand-cell"><span>${esc(p.name)}${isNew ? ' 🆕' : ''}</span><b class="${cls}">${fmtDelta(d)}</b></div>`;
        }).join('')}
      </div>
      ${i === latest ? '<button class="undo-hand-btn" data-action="undo">↩ Undo this hand</button>' : ''}` : ''}
    </div>`).join('')}
  </div>
  <div class="screen-foot">
    <button class="wipe-btn ${state.confirmWipe ? 'confirm' : ''}" data-action="wipe-new-game">
      ${state.confirmWipe ? 'Tap again to confirm — scores will be wiped' : 'Start a New Game (wipes scores)'}
    </button>
  </div>
</div>`;
}

function initEntryScroll() {
  const wrap = app.querySelector('.entry-scroll');
  const rows = app.querySelector('.entry-rows');
  if (!wrap || !rows) return;
  const active = rows.querySelector('.entry-row.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
  const update = () => {
    wrap.classList.toggle('can-up', rows.scrollTop > 4);
    wrap.classList.toggle('can-down', rows.scrollTop + rows.clientHeight < rows.scrollHeight - 4);
  };
  rows.addEventListener('scroll', update, { passive: true });
  update();
}

/* ---------- animations ---------- */

function snapshotBoard() {
  const rects = {};
  app.querySelectorAll('.player-card').forEach(el => {
    rects[el.dataset.pid] = el.getBoundingClientRect().top;
  });
  return { totals: totals(), rects };
}

function animateBoard(prev) {
  app.querySelectorAll('.player-card').forEach(el => {
    const pid = el.dataset.pid;
    // FLIP: slide cards from their old rank position to the new one
    const oldTop = prev.rects[pid];
    if (oldTop !== undefined) {
      const dy = oldTop - el.getBoundingClientRect().top;
      if (Math.abs(dy) > 2) {
        el.style.transform = `translateY(${dy}px)`;
        el.style.transition = 'none';
        requestAnimationFrame(() => {
          el.style.transition = 'transform .45s cubic-bezier(.22,1,.36,1)';
          el.style.transform = '';
        });
      }
    }
    // count the total up/down from its previous value
    const totalEl = el.querySelector('.pc-total');
    const to = parseInt(totalEl.dataset.total, 10);
    const from = prev.totals[pid];
    if (from !== undefined && from !== to) {
      el.classList.add('flash');
      countUp(totalEl, from, to);
    }
  });
}

function countUp(el, from, to) {
  const dur = 600;
  const t0 = performance.now();
  function tick(now) {
    const p = Math.min(1, (now - t0) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = fmt(Math.round(from + (to - from) * eased));
    if (p < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function spawnConfetti() {
  const layer = app.querySelector('.confetti-layer');
  if (!layer) return;
  for (let i = 0; i < 70; i++) {
    const c = document.createElement('div');
    const round = Math.random() < 0.35;
    c.className = 'confetti' + (round ? ' round' : '');
    const w = 8 + Math.random() * 4;
    c.style.width = w + 'px';
    c.style.height = (round ? w : 13 + Math.random() * 5) + 'px';
    c.style.left = Math.random() * 100 + '%';
    c.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    const dur = 2.6 + Math.random() * 2.4;
    c.style.animationDuration = dur + 's';
    c.style.animationDelay = -Math.random() * dur + 's';
    layer.appendChild(c);
  }
}

function toast(msg) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1800);
}

/* ---------- actions ---------- */

function addPlayer() {
  const input = app.querySelector('[data-input="name"]');
  if (!input) return;
  const name = input.value.trim();
  if (!name || state.players.length >= MAX_PLAYERS) return;
  state.players.push({ id: String(state.nextId++), name, start: 0, joinedAt: 0 });
  commit();
  const next = app.querySelector('[data-input="name"]');
  if (next) next.focus();
}

function startGame() {
  if (state.players.length < 2) return;
  state.players.forEach(p => { p.start = 0; p.joinedAt = 0; });
  state.hands = [];
  state.celebrated = false;
  state.entry = null;
  state.addPlayer = null;
  state.expanded = null;
  state.screen = 'game';
  commit();
}

function confirmAddPlayer() {
  const ap = state.addPlayer;
  if (!ap) return;
  const name = ap.name.trim();
  if (!name || state.players.length >= MAX_PLAYERS) return;
  let start = 0;
  if (ap.startMode === 'match') {
    const vals = Object.values(totals());
    start = state.mode === 'highest' ? Math.min(...vals) : Math.max(...vals);
  } else if (ap.startMode === 'custom') {
    const v = parseInt(ap.custom, 10);
    start = Number.isFinite(v) ? v : 0;
  }
  state.players.push({ id: String(state.nextId++), name, start, joinedAt: state.hands.length });
  state.addPlayer = null;
  commit();
  toast(`${name} joins at Hand ${state.hands.length + 1}`);
}

function openEntry() {
  const values = {};
  state.players.forEach(p => { values[p.id] = ''; });
  state.entry = { values, active: state.players[0].id };
  commit();
}

function keypadPress(k) {
  const e = state.entry;
  if (!e) return;
  const v = e.values[e.active] ?? '';
  if (k === 'sign') {
    e.values[e.active] = v.startsWith('-') ? v.slice(1) : '-' + v;
  } else if (k === 'back') {
    e.values[e.active] = v.slice(0, -1);
  } else {
    if (v.replace('-', '').length >= 4) return;
    e.values[e.active] = v + k;
  }
  commit();
}

function moveActive(dir) {
  const e = state.entry;
  if (!e) return;
  const idx = state.players.findIndex(p => p.id === e.active);
  const next = clamp(idx + dir, 0, state.players.length - 1);
  e.active = state.players[next].id;
  commit();
}

function saveHand() {
  const e = state.entry;
  if (!e) return;
  const scores = {};
  state.players.forEach(p => {
    const v = parseInt(e.values[p.id], 10);
    scores[p.id] = Number.isFinite(v) ? v : 0;
  });
  const prev = snapshotBoard();
  state.hands.push({ scores, t: Date.now() });
  state.entry = null;

  const t = totals();
  if (crossed(t) && !state.celebrated) {
    state.screen = 'winner';
    commit();
    return;
  }
  commit();
  animateBoard(prev);
}

function undoHand() {
  if (!state.hands.length) return;
  const wasHistory = state.screen === 'history';
  const prev = wasHistory ? null : snapshotBoard();
  state.hands.pop();
  if (!crossed(totals())) state.celebrated = false;
  if (state.expanded !== null && state.expanded >= state.hands.length) state.expanded = null;
  commit();
  if (prev) animateBoard(prev);
  toast('Last hand undone ↩');
}

function wipeNewGame() {
  if (!state.confirmWipe) {
    state.confirmWipe = true;
    commit();
    return;
  }
  state.hands = [];
  state.celebrated = false;
  state.confirmWipe = false;
  state.expanded = null;
  state.screen = 'setup';
  commit();
}

/* ---------- events ---------- */

app.addEventListener('click', ev => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  switch (a) {
    case 'add-player': addPlayer(); break;
    case 'remove-player':
      state.players = state.players.filter(p => p.id !== el.dataset.id);
      commit();
      break;
    case 'set-mode': state.mode = el.dataset.mode; commit(); break;
    case 'start-game': startGame(); break;
    case 'open-entry': openEntry(); break;
    case 'close-entry': state.entry = null; commit(); break;
    case 'entry-row': state.entry.active = el.dataset.id; commit(); break;
    case 'key': keypadPress(el.dataset.k); break;
    case 'save-hand': saveHand(); break;
    case 'undo': undoHand(); break;
    case 'open-add-player':
      state.addPlayer = { name: '', startMode: 'zero', custom: '' };
      commit();
      app.querySelector('.ap-name-input')?.focus();
      break;
    case 'close-add-player': state.addPlayer = null; commit(); break;
    case 'ap-mode':
      state.addPlayer.startMode = el.dataset.mode;
      commit();
      if (el.dataset.mode === 'custom') app.querySelector('.ap-custom-input')?.focus();
      break;
    case 'confirm-add-player': confirmAddPlayer(); break;
    case 'open-history': state.confirmWipe = false; state.expanded = state.hands.length - 1; state.screen = 'history'; commit(); break;
    case 'back-to-game': state.confirmWipe = false; state.screen = 'game'; commit(); break;
    case 'toggle-hand': {
      const i = parseInt(el.dataset.i, 10);
      state.expanded = state.expanded === i ? null : i;
      commit();
      break;
    }
    case 'wipe-new-game': wipeNewGame(); break;
    case 'rematch':
      state.players.forEach(p => { p.start = 0; p.joinedAt = 0; });
      state.hands = [];
      state.celebrated = false;
      state.screen = 'game';
      commit();
      break;
    case 'new-game':
      state.players.forEach(p => { p.start = 0; p.joinedAt = 0; });
      state.hands = [];
      state.celebrated = false;
      state.screen = 'setup';
      commit();
      break;
    case 'keep-playing': state.celebrated = true; state.screen = 'game'; commit(); break;
  }
});

app.addEventListener('input', ev => {
  const target = ev.target.closest('[data-input="target"]');
  if (target) {
    const digits = target.value.replace(/\D/g, '').slice(0, 5);
    if (target.value !== digits) target.value = digits;
    state.target = digits ? parseInt(digits, 10) : null;
    save(); // no re-render — keep focus in the field
    return;
  }
  const apName = ev.target.closest('[data-input="ap-name"]');
  if (apName && state.addPlayer) {
    state.addPlayer.name = apName.value;
    save();
    // keep the note line and confirm button in sync without stealing focus
    const note = app.querySelector('.ap-note');
    if (note) note.textContent = `${apName.value.trim() || 'New player'} joins at Hand ${state.hands.length + 1} — earlier hands show "—" in history`;
    const confirm = app.querySelector('.ap-confirm');
    if (confirm) confirm.disabled = !apName.value.trim() || (state.addPlayer.startMode === 'custom' && state.addPlayer.custom === '');
    return;
  }
  const apCustom = ev.target.closest('[data-input="ap-custom"]');
  if (apCustom && state.addPlayer) {
    const clean = apCustom.value.replace(/(?!^-)\D/g, '').slice(0, 5);
    if (apCustom.value !== clean) apCustom.value = clean;
    state.addPlayer.custom = clean;
    save();
    const confirm = app.querySelector('.ap-confirm');
    if (confirm) confirm.disabled = !state.addPlayer.name.trim() || clean === '';
  }
});

app.addEventListener('keydown', ev => {
  if (ev.key !== 'Enter') return;
  if (ev.target.closest('[data-input="name"]')) {
    ev.preventDefault();
    addPlayer();
  } else if (ev.target.closest('[data-input="ap-name"], [data-input="ap-custom"]')) {
    ev.preventDefault();
    confirmAddPlayer();
  }
});

// physical keyboard support for the score-entry sheet
document.addEventListener('keydown', ev => {
  if (state.addPlayer) {
    if (ev.key === 'Escape') { state.addPlayer = null; commit(); }
    return;
  }
  if (!state.entry) return;
  if (/^[0-9]$/.test(ev.key)) keypadPress(ev.key);
  else if (ev.key === '-' || ev.key === '+') keypadPress('sign');
  else if (ev.key === 'Backspace') keypadPress('back');
  else if (ev.key === 'Enter') saveHand();
  else if (ev.key === 'Escape') { state.entry = null; commit(); }
  else if (ev.key === 'ArrowDown' || ev.key === 'Tab') { ev.preventDefault(); moveActive(1); }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); moveActive(-1); }
  else return;
  ev.preventDefault();
});

render();
