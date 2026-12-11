// Fischer — Equity Calculator. Sends the chosen cards to /api/equity (nginx
// forwards it to the back end), where the simulation runs.

const $ = (id) => document.getElementById(id);
const RANKS = 'AKQJT98765432';
const SUITS = ['s', 'h', 'd', 'c'];
const SUIT_SYMBOL = { s: '♠', h: '♥', d: '♦', c: '♣' };
const SUIT_NAME = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
const MAX_PLAYERS = 6;
const BOARD_LABELS = ['Flop', 'Flop', 'Flop', 'Turn', 'River'];

const PRESETS = [
  { label: 'AA vs KK', hands: [['As', 'Ah'], ['Ks', 'Kd']], board: [] },
  { label: 'QQ vs AK', hands: [['Qs', 'Qh'], ['Ac', 'Kd']], board: [] },
  { label: 'Coin flip: 22 vs AKs', hands: [['2s', '2h'], ['Ac', 'Kc']], board: [] },
  { label: 'Flush draw vs set (flop)', hands: [['Ah', 'Kh'], ['7c', '7d']], board: ['Qh', '7h', '2s'] },
  { label: '18 outs on the turn', hands: [['Ah', 'Kh'], ['2c', '2d']], board: ['Qh', 'Jh', '3s', '7c'] },
  { label: '3-way all-in', hands: [['As', 'Kd'], ['Jc', 'Jh'], ['9s', '8s']], board: [] },
];

// State: each slot holds a card code like "As", or null.
let players = [[null, null], [null, null]];
let board = [null, null, null, null, null];
let active = { kind: 'player', index: 0, slot: 0 };

// ---------- API ----------

async function api(method, url, body) {
  try {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) {
      window.location.replace('login.html');
      return { ok: false, data: {} };
    }
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, data: { error: "Can't reach the server. Check that the back-end VM is running." } };
  }
}

function message(text, type = 'error') {
  const box = $('equity-message');
  box.textContent = text || '';
  box.classList.toggle('error', type === 'error');
  box.classList.toggle('show', Boolean(text));
}

// ---------- Cards ----------

const isRed = (code) => code[1] === 'h' || code[1] === 'd';
const rankText = (code) => (code[0] === 'T' ? '10' : code[0]);
const usedCards = () => new Set([...players.flat(), ...board].filter(Boolean));

function cardFace(code, el) {
  el.replaceChildren();
  el.classList.toggle('red', Boolean(code) && isRed(code));
  el.classList.toggle('filled', Boolean(code));
  if (!code) return;
  const r = document.createElement('span');
  r.className = 'mini-rank';
  r.textContent = rankText(code);
  const s = document.createElement('span');
  s.className = 'mini-suit';
  s.textContent = SUIT_SYMBOL[code[1]];
  el.append(r, s);
}

function isActive(kind, index, slot) {
  return active && active.kind === kind && active.index === index && active.slot === slot;
}

// A slot button: click an empty slot to select it; click a filled one to take the card back.
function makeSlot(kind, index, slot, code, label) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'slot' + (isActive(kind, index, slot) ? ' active' : '');
  btn.setAttribute('aria-label', code ? `${label}: ${rankText(code)} of ${SUIT_NAME[code[1]]} (click to remove)` : `${label}: empty`);
  cardFace(code, btn);
  btn.addEventListener('click', () => {
    if (kind === 'player') players[index][slot] = null;
    else board[slot] = null;
    active = { kind, index, slot };
    message('');
    render();
  });
  return btn;
}

// Moves the selection to the next empty slot after a card is placed.
function advance() {
  const order = [];
  players.forEach((p, i) => p.forEach((_, s) => order.push({ kind: 'player', index: i, slot: s })));
  board.forEach((_, s) => order.push({ kind: 'board', index: 0, slot: s }));
  const value = (o) => (o.kind === 'player' ? players[o.index][o.slot] : board[o.slot]);
  // With nothing selected (e.g. after a preset), search from the first slot.
  const start = active ? order.findIndex((o) => isActive(o.kind, o.index, o.slot)) : -1;
  const fromHand = Boolean(active) && active.kind === 'player';
  for (let i = 1; i <= order.length; i++) {
    const o = order[(start + i + order.length) % order.length];
    // After filling a player's card, stop at the end of the hands: the board is optional.
    if (o.kind === 'board' && fromHand) break;
    if (!value(o)) {
      active = o;
      return;
    }
  }
  active = null;
}

function pick(code) {
  if (!active) {
    message('Choose an empty slot first.');
    return;
  }
  if (active.kind === 'player') players[active.index][active.slot] = code;
  else board[active.slot] = code;
  message('');
  advance();
  render();
}

// ---------- Drawing ----------

function renderPlayers() {
  const box = $('players');
  box.replaceChildren();
  players.forEach((hand, i) => {
    const row = document.createElement('div');
    row.className = 'player-row';
    const name = document.createElement('span');
    name.className = 'player-name';
    name.textContent = `Player ${i + 1}`;
    const slots = document.createElement('div');
    slots.className = 'slot-row';
    hand.forEach((code, s) => slots.append(makeSlot('player', i, s, code, `Player ${i + 1} card ${s + 1}`)));
    row.append(name, slots);
    if (players.length > 2) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-ghost btn-small remove-player';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove player ${i + 1}`);
      remove.addEventListener('click', () => {
        players.splice(i, 1);
        active = { kind: 'player', index: 0, slot: 0 };
        $('results').hidden = true;
        render();
      });
      row.append(remove);
    }
    box.append(row);
  });
  $('add-player').disabled = players.length >= MAX_PLAYERS;
}

function renderBoard() {
  const row = $('board');
  row.replaceChildren();
  board.forEach((code, s) => {
    const wrap = document.createElement('div');
    wrap.className = 'board-slot' + (s === 3 ? ' gap' : '');
    const label = document.createElement('span');
    label.className = 'slot-label';
    label.textContent = BOARD_LABELS[s];
    wrap.append(makeSlot('board', 0, s, code, `${BOARD_LABELS[s]} card`), label);
    row.append(wrap);
  });
}

function renderPicker() {
  const picker = $('picker');
  picker.replaceChildren();
  const used = usedCards();
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      const code = rank + suit;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pick-card';
      btn.disabled = used.has(code);
      btn.setAttribute('aria-label', `${rankText(code)} of ${SUIT_NAME[suit]}`);
      cardFace(code, btn);
      btn.addEventListener('click', () => pick(code));
      picker.append(btn);
    }
  }
  let hint;
  if (active) {
    hint = `Choosing: ${active.kind === 'player' ? `Player ${active.index + 1}, card ${active.slot + 1}` : `${BOARD_LABELS[active.slot]} card`}`;
  } else if (board.some((c) => !c)) {
    hint = 'Hands are ready. Click Calculate, or click a board slot to add board cards.';
  } else {
    hint = 'All cards are chosen. Click any card on the left to change it.';
  }
  $('picker-hint').textContent = hint;
}

function render() {
  renderPlayers();
  renderBoard();
  renderPicker();
}

function renderPresets() {
  for (const preset of PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-ghost btn-small';
    btn.textContent = preset.label;
    btn.addEventListener('click', () => {
      players = preset.hands.map((h) => [...h]);
      board = [...preset.board, null, null, null, null, null].slice(0, 5);
      active = null;
      advance();
      render();
      calculate();
    });
    $('presets').append(btn);
  }
}

// ---------- Calculating ----------

function renderResults(r) {
  const howMany = r.boards.toLocaleString('en-US');
  const onBoard = board.filter(Boolean).length;
  let line;
  if (r.method === 'monte-carlo') line = `Monte Carlo: ${howMany} random boards. ± is the 95% margin of error.`;
  else if (onBoard === 5) line = 'Exact: the board is complete, so the result is certain.';
  else if (onBoard === 4) line = `Exact: tried all ${howMany} possible river cards.`;
  else line = `Exact: tried all ${howMany} possible turn-and-river combinations.`;
  $('method-line').textContent = `${line} (${r.durationMs} ms)`;

  const rows = $('result-rows');
  rows.replaceChildren();
  const best = Math.max(...r.players.map((p) => p.equity));
  r.players.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'result-row' + (p.equity === best ? ' leader' : '');

    const who = document.createElement('div');
    who.className = 'result-who';
    const name = document.createElement('span');
    name.className = 'player-name';
    name.textContent = `Player ${i + 1}`;
    const hand = document.createElement('span');
    hand.className = 'result-hand';
    for (const code of p.hand) {
      const c = document.createElement('span');
      c.className = 'mini-card';
      cardFace(code, c);
      hand.append(c);
    }
    who.append(name, hand);
    if (p.madeHand) {
      const made = document.createElement('span');
      made.className = 'muted small';
      made.textContent = p.madeHand;
      who.append(made);
    }

    const barWrap = document.createElement('div');
    barWrap.className = 'equity-bar';
    const fill = document.createElement('span');
    fill.style.width = `${p.equity}%`;
    barWrap.append(fill);

    const nums = document.createElement('div');
    nums.className = 'result-nums';
    const big = document.createElement('strong');
    big.textContent = `${p.equity.toFixed(2)}%`;
    const detail = document.createElement('span');
    detail.className = 'muted small';
    detail.textContent = `Win ${p.win.toFixed(1)}% · Tie ${p.tie.toFixed(1)}%` + (p.margin ? ` · ±${p.margin.toFixed(2)}` : '');
    nums.append(big, detail);

    row.append(who, barWrap, nums);
    rows.append(row);
  });
  $('results').hidden = false;
}

async function calculate() {
  message('');
  const incomplete = players.findIndex((h) => h.filter(Boolean).length !== 2);
  if (incomplete !== -1) return message(`Player ${incomplete + 1} needs 2 cards.`);
  const boardCards = board.filter(Boolean);
  if (![0, 3, 4, 5].includes(boardCards.length)) {
    return message('The board needs 0, 3, 4 or 5 cards (preflop, flop, turn or river).');
  }
  const button = $('calculate');
  button.disabled = true;
  button.textContent = 'Calculating…';
  const result = await api('POST', '/api/equity', {
    hands: players,
    board: boardCards,
    iterations: Number($('iterations').value),
  });
  button.disabled = false;
  button.textContent = 'Calculate equity';
  if (!result.ok) return message(result.data.error || 'Could not calculate.');
  renderResults(result.data);
}

// ---------- Start ----------

$('add-player').addEventListener('click', () => {
  if (players.length >= MAX_PLAYERS) return;
  players.push([null, null]);
  active = { kind: 'player', index: players.length - 1, slot: 0 };
  render();
});

$('clear-all').addEventListener('click', () => {
  players = [[null, null], [null, null]];
  board = [null, null, null, null, null];
  active = { kind: 'player', index: 0, slot: 0 };
  $('results').hidden = true;
  message('');
  render();
});

$('calculate').addEventListener('click', calculate);

$('logout-button').addEventListener('click', async () => {
  await api('POST', '/api/auth/logout');
  window.location.href = 'login.html';
});

async function init() {
  const me = await api('GET', '/api/auth/me');
  if (!me.ok) return;
  $('nav-user').textContent = '@' + me.data.user.username;
  $('equity-page').hidden = false;
  renderPresets();
  render();
}

init();
