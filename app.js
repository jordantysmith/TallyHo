'use strict';

const KEY = 'tallyho.v1';            // your own game
const REMOTE_KEY = 'tallyho.remote'; // a game you joined with a share code (kept separate so joining never overwrites yours)
const MAX_PLAYERS = 16;
const CROWDED = 9; // from this many players, scoreboard and standings switch to compact cards
const CONFETTI_COLORS = ['#7d1f3a', '#1c1416', '#d9a04c'];
const POLL_MS = 3000;
const RETRY_MS = 4000;

const app = document.getElementById('app');

/* ---------- state ---------- */

function defaultState() {
  return {
    screen: 'setup',        // setup | game | history | winner | waiting | ended
    phase: 'setup',         // setup | playing — shared with everyone watching
    players: [],            // {id, name, start, joinedAt}  start = starting score, joinedAt = hand index they joined before
    nextId: 1,
    target: null,
    mode: 'highest',        // highest | lowest
    hands: [],              // {id, scores: {playerId: number}, t: epoch ms}
    celebrated: false,      // winner screen already shown & dismissed via "keep playing"
    entry: null,            // {values: {id: string}, active: id}
    addPlayer: null,        // {name, startMode: zero|match|custom, custom: string}
    expanded: null,         // expanded hand index on history screen
    confirmWipe: false,
    sync: null,             // {code, role: owner|keeper|viewer, key, keeperKey?, version, dirty?}
    shareOpen: false,
  };
}

function loadSlot(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s || !Array.isArray(s.players) || !Array.isArray(s.hands)) return null;
    // older saves had no start/joinedAt, hand ids or phase
    s.players.forEach(p => { p.start = p.start ?? 0; p.joinedAt = p.joinedAt ?? 0; });
    s.hands.forEach((h, i) => { h.id = h.id ?? `h${i}-${h.t}`; });
    s.phase = s.phase ?? (s.screen === 'setup' ? 'setup' : 'playing');
    return Object.assign(defaultState(), s, { shareOpen: false });
  } catch {
    return null;
  }
}

let state = loadSlot(REMOTE_KEY) || loadSlot(KEY) || defaultState();

function role() { return state.sync ? state.sync.role : 'owner'; }
function canEdit() { return role() !== 'viewer'; }
function isOwner() { return role() === 'owner'; }

function save() {
  const slot = state.sync && state.sync.role !== 'owner' ? REMOTE_KEY : KEY;
  try { localStorage.setItem(slot, JSON.stringify(state)); } catch { /* storage full/blocked */ }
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

function uid() {
  const a = new Uint32Array(2);
  crypto.getRandomValues(a);
  return a[0].toString(36) + a[1].toString(36);
}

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

const SHARE_ICON = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>';

function render() {
  // re-renders (including live updates from other devices) must not kick you out of a text field
  const focused = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.input
    ? { input: document.activeElement.dataset.input, value: document.activeElement.value,
        start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd }
    : null;

  const views = { setup: viewSetup, game: viewGame, history: viewHistory, winner: viewWinner, waiting: viewWaiting, ended: viewEnded };
  app.innerHTML = (views[state.screen] || viewGame)() + (state.shareOpen ? viewShare() : '');
  if (state.screen === 'winner') spawnConfetti();
  if (state.entry && state.screen === 'game') initEntryScroll();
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
  if (focused) {
    const el = app.querySelector(`[data-input="${focused.input}"]`);
    if (el) {
      if (el.value === '' && focused.value) el.value = focused.value;
      el.focus();
      try { el.setSelectionRange(focused.start, focused.end); } catch { /* not a text input */ }
    }
  }
}

function viewLiveBar() {
  const s = state.sync;
  if (!s) return '';
  const label = { owner: 'Sharing', keeper: 'Scorekeeper', viewer: 'View only' }[s.role];
  return `
  <button class="live-bar ${online ? '' : 'offline'}" data-action="open-share">
    <span class="live-dot"></span><span class="live-text">${online ? 'Live' : 'Reconnecting…'}</span> · ${esc(s.code)} · ${label}
  </button>`;
}

function viewSetup() {
  const n = state.players.length;
  const canStart = n >= 2;
  return `
<div class="screen">
  ${viewLiveBar()}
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
    ${state.sync || !sharingAvailable ? '' : `
    <div class="section">
      <div class="section-label">Joining a friend's game?</div>
      <div class="add-row">
        <input class="name-input join-input" data-input="join" type="text" maxlength="11" placeholder="Share code" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go">
        <button class="add-btn" data-action="join">Join</button>
      </div>
    </div>`}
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
  const sharing = !!state.sync;
  const sub = state.target
    ? `${state.mode === 'highest' ? 'First to' : 'Lowest wins · to'} ${state.target} · Hand ${Math.max(played, 1)}`
    : `${state.mode === 'lowest' ? 'Lowest wins · ' : ''}Hand ${Math.max(played, 1)}`;

  return `
<div class="screen">
  ${viewLiveBar()}
  <div class="board-head">
    <div>
      <div class="board-logo">Tally<span class="accent">Ho!</span></div>
      <div class="board-sub">${sub}</div>
    </div>
    <div class="head-btns">
      ${canEdit() ? `<button class="icon-btn" data-action="undo" ${played ? '' : 'disabled'} aria-label="Undo last hand">↩</button>` : ''}
      <button class="icon-btn" data-action="open-history" aria-label="Hand history">≡</button>
      ${sharing || sharingAvailable ? `<button class="icon-btn ${sharing ? 'live' : ''}" data-action="open-share" aria-label="Share live scores">${SHARE_ICON}</button>` : ''}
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
    ${canEdit() && state.players.length < MAX_PLAYERS ? `
    <button class="add-mid-btn" data-action="open-add-player">＋ Add player mid-game</button>` : ''}
  </div>
  ${canEdit() ? `
  <div class="screen-foot sticky-foot">
    <button class="pill-cta" data-action="open-entry">＋ Add Scores</button>
  </div>` : `
  <div class="screen-foot sticky-foot">
    <div class="viewer-note">Scores update here automatically as they're entered.</div>
  </div>`}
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
  ${viewLiveBar()}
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
    ${isOwner() ? `
    <div class="winner-btn-row">
      <button class="ghost-btn" data-action="rematch">Rematch</button>
      <button class="solid-btn" data-action="new-game">New Game</button>
    </div>` : '<div class="viewer-note">The host can start a rematch from their phone.</div>'}
    <button class="keep-btn" data-action="keep-playing">${role() === 'viewer' ? 'Keep watching' : 'Keep playing'} — scores keep counting →</button>
  </div>
</div>`;
}

function viewHistory() {
  const hands = state.hands;
  const latest = hands.length - 1;
  return `
<div class="screen">
  ${viewLiveBar()}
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
      ${i === latest && canEdit() ? '<button class="undo-hand-btn" data-action="undo">↩ Undo this hand</button>' : ''}` : ''}
    </div>`).join('')}
  </div>
  ${isOwner() ? `
  <div class="screen-foot">
    <button class="wipe-btn ${state.confirmWipe ? 'confirm' : ''}" data-action="wipe-new-game">
      ${state.confirmWipe ? 'Tap again to confirm — scores will be wiped' : 'Start a New Game (wipes scores)'}
    </button>
  </div>` : ''}
</div>`;
}

function viewWaiting() {
  return `
<div class="screen center-screen">
  ${viewLiveBar()}
  <div class="center-body">
    <div class="wait-dots"><span></span><span></span><span></span></div>
    <div class="center-title">Shuffling up…</div>
    <div class="center-sub">The host is setting up the next game. Scores will show up here as soon as it starts.</div>
  </div>
  <div class="screen-foot">
    <button class="ghost-btn wide" data-action="leave">Leave game</button>
  </div>
</div>`;
}

function viewEnded() {
  return `
<div class="screen center-screen">
  <div class="center-body">
    <div class="center-title">Game over… for now</div>
    <div class="center-sub">Game ${esc(state.sync ? state.sync.code : '')} isn’t being shared anymore — the host stopped sharing or it expired.</div>
  </div>
  <div class="screen-foot">
    <button class="cta" data-action="leave">Back to my game</button>
  </div>
</div>`;
}

function viewShare() {
  const s = state.sync;
  if (!s) {
    return `
<div class="sheet-dim" data-action="close-share"></div>
<div class="sheet" role="dialog" aria-label="Share live scores">
  <div class="sheet-handle"></div>
  <div class="ap-head">
    <div class="sheet-title">Share live scores</div>
    <div class="ap-sub">Friends follow along on their own phones — no app or sign-up.</div>
  </div>
  <div class="link-card">
    <div class="link-card-title">View-only link</div>
    <div class="link-card-sub">A live scoreboard and history that updates as you play.</div>
  </div>
  <div class="link-card">
    <div class="link-card-title">Scorekeeper link</div>
    <div class="link-card-sub">Lets someone else enter scores, undo, and add players.</div>
  </div>
  <div class="ap-note">You get both. Games stay live for 48 hours after the last change.</div>
  <div class="ap-btns">
    <button class="ap-cancel" data-action="close-share">Not now</button>
    <button class="ap-confirm" data-action="start-sharing" ${shareBusy ? 'disabled' : ''}>${shareBusy ? 'Starting…' : 'Start sharing'}</button>
  </div>
</div>`;
  }
  const keeperCode = s.role === 'owner' ? s.keeperKey : s.role === 'keeper' ? s.key : null;
  const linkBtns = which => `
    <div class="link-btns">
      <button class="link-btn" data-action="copy-link" data-which="${which}">Copy link</button>
      ${navigator.share ? `<button class="link-btn solid" data-action="share-link" data-which="${which}">Share…</button>` : ''}
    </div>`;
  return `
<div class="sheet-dim" data-action="close-share"></div>
<div class="sheet" role="dialog" aria-label="Live game">
  <div class="sheet-handle"></div>
  <div class="share-code">
    <div class="share-code-label">Game code</div>
    <div class="share-code-value">${esc(s.code)}</div>
  </div>
  <div class="link-card">
    <div class="link-card-title">View-only link</div>
    <div class="link-card-sub">Live scoreboard · can't change anything · code <b>${esc(s.code)}</b></div>
    ${linkBtns('view')}
  </div>
  ${keeperCode ? `
  <div class="link-card">
    <div class="link-card-title">Scorekeeper link</div>
    <div class="link-card-sub">Can add scores, undo & add players · code <b>${esc(s.code)}-${esc(keeperCode)}</b></div>
    ${linkBtns('keeper')}
  </div>` : ''}
  <div class="ap-btns">
    ${s.role === 'owner'
      ? `<button class="ap-cancel danger" data-action="stop-sharing">Stop sharing</button>`
      : `<button class="ap-cancel danger" data-action="leave">Leave game</button>`}
    <button class="ap-confirm" data-action="close-share">Done</button>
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
  setTimeout(() => el.remove(), 2200);
}

/* ---------- live sync ---------- */

// The shared part of a game. Everything else in `state` is this device's own UI.
function docOf(s) {
  return { players: s.players, hands: s.hands, target: s.target, mode: s.mode, phase: s.phase };
}

// Never trust a doc from the server: it was written by another device and ends up in innerHTML.
function sanitizeDoc(d) {
  d = d && typeof d === 'object' ? d : {};
  const int = (v, dflt = 0) => (Number.isFinite(+v) && v !== null && v !== '' ? clamp(Math.trunc(+v), -9999999, 9999999) : dflt);
  const idOk = id => typeof id === 'string' && /^[\w-]{1,24}$/.test(id);
  const seen = new Set();
  const players = (Array.isArray(d.players) ? d.players : [])
    .filter(p => p && idOk(p.id) && !seen.has(p.id) && seen.add(p.id))
    .slice(0, MAX_PLAYERS)
    .map(p => ({ id: p.id, name: String(p.name ?? '').slice(0, 14) || '?', start: int(p.start), joinedAt: Math.max(0, int(p.joinedAt)) }));
  const hands = (Array.isArray(d.hands) ? d.hands : []).slice(0, 2000).map((h, i) => {
    const scores = {};
    if (h && h.scores && typeof h.scores === 'object') {
      for (const id of Object.keys(h.scores)) if (seen.has(id)) scores[id] = int(h.scores[id]);
    }
    const t = int(h && h.t, 0);
    return { id: h && idOk(h.id) ? h.id : `h${i}-${t}`, t, scores };
  });
  return {
    players,
    hands,
    target: int(d.target, 0) > 0 ? int(d.target) : null,
    mode: d.mode === 'lowest' ? 'lowest' : 'highest',
    phase: d.phase === 'setup' ? 'setup' : 'playing',
  };
}

let pending = [];   // game changes applied here but not yet confirmed by the server
let pushing = false;
let online = true;
let shareBusy = false;
let sharingAvailable = false; // set once the server confirms it has a database

// Hide the share/join entry points unless the server can actually store shared games
// (it answers 503 when no Upstash store is connected).
async function checkSharing() {
  try {
    const r = await fetch('/api/game?code=PING', { cache: 'no-store' });
    const available = r.status === 404 || r.status === 200;
    if (available !== sharingAvailable) {
      sharingAvailable = available;
      render();
    }
  } catch { /* offline — try again when the connection comes back */ }
}
let pollTimer = null;
let retryTimer = null;

// Every change to shared game data goes through here, as a function of the game doc. When
// sharing, the same function is replayed on the server's latest copy if someone else saved
// first — so two scorekeepers saving at once both keep their hands.
function mutate(fn) {
  fn(state);
  if (state.sync && state.sync.role !== 'viewer') {
    pending.push(fn);
    state.sync.dirty = true;
    flush();
  }
}

async function api(method, params, { body, key } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (key) headers['X-Tally-Key'] = key;
  const res = await fetch('/api/game?' + new URLSearchParams(params), {
    method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store',
  });
  let json = {};
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, body: json };
}

function setOnline(value) {
  if (online === value) return;
  online = value;
  const bar = app.querySelector('.live-bar');
  if (bar) {
    bar.classList.toggle('offline', !online);
    bar.querySelector('.live-text').textContent = online ? 'Live' : 'Reconnecting…';
  }
}

async function flush() {
  const sync = state.sync;
  if (pushing || !pending.length || !sync || sync.role === 'viewer' || sync.gone) return;
  pushing = true;
  clearTimeout(retryTimer);
  const count = pending.length;
  let again = false;
  try {
    const r = await api('PUT', { code: sync.code }, { body: { base: sync.version, doc: docOf(state) }, key: sync.key });
    if (state.sync !== sync) return; // left this game while the request was in flight
    if (r.status === 200) {
      setOnline(true);
      sync.version = r.body.version;
      pending.splice(0, count);
      if (!pending.length) sync.dirty = false;
      save();
      again = pending.length > 0;
    } else if (r.status === 409) {
      setOnline(true);
      const doc = sanitizeDoc(r.body.doc);
      pending.forEach(fn => fn(doc));
      sync.version = r.body.version;
      applyDoc(doc, true);
      again = true;
    } else if (r.status === 404) {
      pending = [];
      sessionGone();
    } else if (r.status === 403) {
      pending = [];
      sync.dirty = false;
      toast("This device can't edit that game anymore");
    } else {
      throw new Error('push failed: ' + r.status);
    }
  } catch {
    setOnline(false);
    retryTimer = setTimeout(flush, RETRY_MS);
  } finally {
    pushing = false;
  }
  if (again) flush();
}

async function poll() {
  clearTimeout(pollTimer);
  const sync = state.sync;
  if (!sync || sync.gone || document.hidden) return;
  if (!pushing && !pending.length) {
    try {
      const r = await api('GET', { code: sync.code, v: sync.version });
      if (state.sync !== sync) return;
      if (r.status === 200) {
        setOnline(true);
        if (!r.body.unchanged && !pushing && !pending.length) {
          sync.version = r.body.version;
          applyDoc(sanitizeDoc(r.body.doc), true);
        }
      } else if (r.status === 404) {
        return sessionGone();
      } else {
        setOnline(false);
      }
    } catch {
      setOnline(false);
    }
  }
  if (state.sync === sync) pollTimer = setTimeout(poll, POLL_MS);
}

// Bring a doc from the server into this device's state, keeping its own UI where it can.
function applyDoc(doc, fromServer) {
  const onBoard = state.screen === 'game' && !state.entry && !state.addPlayer;
  const prev = onBoard ? snapshotBoard() : null;
  const prevHands = state.hands.length;
  Object.assign(state, doc);

  const t = totals();
  if (!crossed(t)) state.celebrated = false;
  if (state.expanded !== null && state.expanded >= state.hands.length) state.expanded = null;
  if (state.entry) {
    state.players.forEach(p => { if (!(p.id in state.entry.values)) state.entry.values[p.id] = ''; });
    if (!state.players.some(p => p.id === state.entry.active)) state.entry.active = state.players[0]?.id;
  }
  if (!isOwner()) {
    if (state.phase === 'setup') {
      state.screen = 'waiting';
      state.entry = null;
      state.addPlayer = null;
    } else if (state.screen === 'waiting') {
      state.screen = 'game';
    }
  }
  if (state.phase === 'playing' && crossed(t) && !state.celebrated && ['game', 'history'].includes(state.screen)) {
    state.screen = 'winner';
  }
  if (state.screen === 'winner' && !crossed(t)) state.screen = 'game';

  save();
  render();
  if (prev && state.screen === 'game') animateBoard(prev);
  if (fromServer && state.hands.length > prevHands && state.screen !== 'winner') {
    toast(`Hand ${state.hands.length} scores are in`);
  }
}

function startSync() {
  clearTimeout(pollTimer);
  if (!state.sync || state.sync.gone) return;
  if (state.sync.dirty && !pending.length && state.sync.role !== 'viewer') {
    // changes made before a reload that never reached the server: send them now
    const snap = JSON.parse(JSON.stringify(docOf(state)));
    pending.push(g => Object.assign(g, JSON.parse(JSON.stringify(snap))));
  }
  flush();
  poll();
}

function stopSync() {
  clearTimeout(pollTimer);
  clearTimeout(retryTimer);
  pending = [];
  online = true;
}

function sessionGone() {
  stopSync();
  if (!state.sync) return;
  if (isOwner()) {
    state.sync = null;
    state.shareOpen = false;
    commit();
    toast('Live sharing ended — the game expired');
  } else {
    state.sync.gone = true;
    state.screen = 'ended';
    state.shareOpen = false;
    state.entry = null;
    state.addPlayer = null;
    commit();
  }
}

async function startSharing() {
  if (shareBusy) return;
  shareBusy = true;
  render();
  try {
    const r = await api('POST', {}, { body: { doc: docOf(state) } });
    if (r.status !== 201) throw new Error(r.body.error || 'Could not start sharing');
    state.sync = { code: r.body.code, role: 'owner', key: r.body.ownerKey, keeperKey: r.body.keeperKey, version: r.body.version };
    online = true;
    save();
    startSync();
  } catch (err) {
    toast(err instanceof TypeError ? "Can't reach the server — check your connection" : err.message);
  } finally {
    shareBusy = false;
    render();
  }
}

async function stopSharing() {
  const sync = state.sync;
  if (!sync || sync.role !== 'owner') return;
  stopSync();
  state.sync = null;
  state.shareOpen = false;
  commit();
  try {
    await api('DELETE', { code: sync.code }, { key: sync.key });
    toast('Stopped sharing');
  } catch {
    toast('Stopped sharing here — viewers may see the last scores until it expires');
  }
}

function parseCode(input) {
  const m = String(input || '').toUpperCase().replace(/[\s-]/g, '').match(/^([A-Z]{4})([0-9A-Z]{5})?$/);
  return m ? { code: m[1], key: m[2] || null } : null;
}

async function joinGame(input) {
  const parsed = parseCode(input);
  if (!parsed) { toast('Codes look like KQRT, or KQRT-7HXM2 to keep score'); return; }
  const { code, key } = parsed;

  const own = loadSlot(KEY);
  if (own && own.sync && own.sync.code === code) {
    if (state.sync && state.sync.role !== 'owner') leaveGame(true);
    toast("That's your own game");
    return;
  }

  let r;
  try {
    r = await api('GET', { code }, { key });
  } catch {
    toast("Can't reach the server — check your connection");
    return;
  }
  if (r.status === 404) { toast(`No live game with code ${code}`); return; }
  if (r.status !== 200) { toast(r.body.error || 'Could not join that game'); return; }

  save(); // park your own game (or the previous remote one) before switching
  stopSync();
  state = Object.assign(defaultState(), sanitizeDoc(r.body.doc));
  state.sync = { code, role: key ? 'keeper' : 'viewer', key, version: r.body.version };
  state.celebrated = crossed(totals()); // joining a game that's already won shouldn't throw confetti
  state.screen = state.phase === 'setup' ? 'waiting' : 'game';
  commit();
  startSync();
  toast(key ? `Joined ${code} as a scorekeeper` : `Watching ${code} live`);
}

function leaveGame(quiet) {
  stopSync();
  try { localStorage.removeItem(REMOTE_KEY); } catch { /* ignore */ }
  state = loadSlot(KEY) || defaultState();
  render();
  startSync();
  if (!quiet) toast('Back to your game');
}

function shareUrl(which) {
  const s = state.sync;
  const keeperKey = s.role === 'owner' ? s.keeperKey : s.key;
  return `${location.origin}${location.pathname}#g=${s.code}${which === 'keeper' ? '&k=' + keeperKey : ''}`;
}

function shareText(which) {
  const s = state.sync;
  return which === 'keeper'
    ? `Help keep score in our TallyHo! game (code ${s.code}-${s.role === 'owner' ? s.keeperKey : s.key})`
    : `Follow our TallyHo! game live (code ${s.code})`;
}

async function copyLink(which) {
  const url = shareUrl(which);
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = url;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(which === 'keeper' ? 'Scorekeeper link copied' : 'View-only link copied');
}

async function shareLink(which) {
  try {
    await navigator.share({ title: 'TallyHo!', text: shareText(which), url: shareUrl(which) });
  } catch (err) {
    if (err && err.name !== 'AbortError') copyLink(which);
  }
}

// links look like  https://…/#g=KQRT  (view) or  #g=KQRT&k=7HXM2  (scorekeeper)
function takeJoinFromHash() {
  const params = new URLSearchParams(location.hash.slice(1));
  const g = params.get('g');
  if (!g) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return g + (params.get('k') || '');
}

/* ---------- actions ---------- */

function addPlayer() {
  const input = app.querySelector('[data-input="name"]');
  if (!input) return;
  const name = input.value.trim();
  if (!name || state.players.length >= MAX_PLAYERS) return;
  input.value = '';
  state.players.push({ id: uid(), name, start: 0, joinedAt: 0 });
  commit();
  const next = app.querySelector('[data-input="name"]');
  if (next) next.focus();
}

function startGame() {
  if (state.players.length < 2) return;
  const players = state.players.map(p => ({ ...p, start: 0, joinedAt: 0 }));
  const { target, mode } = state;
  mutate(g => {
    g.players = JSON.parse(JSON.stringify(players));
    g.target = target;
    g.mode = mode;
    g.hands = [];
    g.phase = 'playing';
  });
  state.celebrated = false;
  state.entry = null;
  state.addPlayer = null;
  state.expanded = null;
  state.screen = 'game';
  commit();
}

function resetGame(phase) {
  mutate(g => {
    g.players.forEach(p => { p.start = 0; p.joinedAt = 0; });
    g.hands = [];
    g.phase = phase;
  });
  state.celebrated = false;
  state.confirmWipe = false;
  state.expanded = null;
  state.screen = phase === 'setup' ? 'setup' : 'game';
  commit();
}

function confirmAddPlayer() {
  const ap = state.addPlayer;
  if (!ap || !canEdit()) return;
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
  const id = uid();
  mutate(g => {
    if (g.players.length < MAX_PLAYERS && !g.players.some(p => p.id === id)) {
      g.players.push({ id, name, start, joinedAt: g.hands.length });
    }
  });
  state.addPlayer = null;
  commit();
  toast(`${name} joins at Hand ${state.hands.length + 1}`);
}

function openEntry() {
  if (!canEdit() || !state.players.length) return;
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
  if (!e || !canEdit()) return;
  const scores = {};
  state.players.forEach(p => {
    const v = parseInt(e.values[p.id], 10);
    scores[p.id] = Number.isFinite(v) ? v : 0;
  });
  const hand = { id: uid(), t: Date.now(), scores };
  const prev = snapshotBoard();
  state.entry = null;
  mutate(g => {
    if (!g.hands.some(h => h.id === hand.id)) g.hands.push(JSON.parse(JSON.stringify(hand)));
  });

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
  if (!state.hands.length || !canEdit()) return;
  const id = state.hands[state.hands.length - 1].id;
  const prev = state.screen === 'history' ? null : snapshotBoard();
  mutate(g => {
    const i = g.hands.findIndex(h => h.id === id);
    if (i !== -1) g.hands.splice(i, 1);
  });
  if (!crossed(totals())) state.celebrated = false;
  if (state.expanded !== null && state.expanded >= state.hands.length) state.expanded = null;
  commit();
  if (prev) animateBoard(prev);
  toast('Last hand undone ↩');
}

function wipeNewGame() {
  if (!isOwner()) return;
  if (!state.confirmWipe) {
    state.confirmWipe = true;
    commit();
    return;
  }
  resetGame('setup');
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
    case 'join': joinGame(app.querySelector('[data-input="join"]')?.value); break;
    case 'open-entry': openEntry(); break;
    case 'close-entry': state.entry = null; commit(); break;
    case 'entry-row': state.entry.active = el.dataset.id; commit(); break;
    case 'key': keypadPress(el.dataset.k); break;
    case 'save-hand': saveHand(); break;
    case 'undo': undoHand(); break;
    case 'open-add-player':
      if (!canEdit()) break;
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
    case 'rematch': if (isOwner()) resetGame('playing'); break;
    case 'new-game': if (isOwner()) resetGame('setup'); break;
    case 'keep-playing': state.celebrated = true; state.screen = 'game'; commit(); break;
    case 'open-share': state.shareOpen = true; commit(); break;
    case 'close-share': state.shareOpen = false; commit(); break;
    case 'start-sharing': startSharing(); break;
    case 'stop-sharing': stopSharing(); break;
    case 'copy-link': copyLink(el.dataset.which); break;
    case 'share-link': shareLink(el.dataset.which); break;
    case 'leave': leaveGame(); break;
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
  } else if (ev.target.closest('[data-input="join"]')) {
    ev.preventDefault();
    joinGame(ev.target.value);
  } else if (ev.target.closest('[data-input="ap-name"], [data-input="ap-custom"]')) {
    ev.preventDefault();
    confirmAddPlayer();
  }
});

// physical keyboard support for the score-entry sheet
document.addEventListener('keydown', ev => {
  if (state.shareOpen) {
    if (ev.key === 'Escape') { state.shareOpen = false; commit(); }
    return;
  }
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

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { flush(); poll(); }
});
window.addEventListener('online', () => { flush(); poll(); if (!sharingAvailable) checkSharing(); });
window.addEventListener('hashchange', () => {
  const join = takeJoinFromHash();
  if (join) joinGame(join);
});

render();
const joinFromLink = takeJoinFromHash();
if (joinFromLink) joinGame(joinFromLink);
else startSync();
checkSharing();
