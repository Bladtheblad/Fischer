// Fischer — Bankroll Stats page. Talks to /api/bankroll/* (nginx forwards it to the back end).

const $ = (id) => document.getElementById(id);

// ---------- Formatting ----------

const money = (n, { sign = false } = {}) => {
  if (n === null || n === undefined) return '–';
  const text = Math.abs(n).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: Math.abs(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
  if (n < 0) return '−' + text;
  return (sign && n > 0 ? '+' : '') + text;
};
const perHour = (n, opts) => (n === null || n === undefined ? '–' : `${money(n, opts)}/hr`);
const shortDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const longDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function percent(p) {
  if (p === null || p === undefined) return '–';
  const v = p * 100;
  if (v === 0) return '0%';
  if (v < 0.01) return '< 0.01%';
  if (v >= 99.99 && v < 100) return '> 99.99%';
  return `${v < 1 ? v.toFixed(2) : v.toFixed(1)}%`;
}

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

function filterQuery() {
  const params = new URLSearchParams();
  for (const [key, el] of [['from', 'f-from'], ['to', 'f-to'], ['gameType', 'f-game'], ['q', 'f-q']]) {
    const value = $(el).value.trim();
    if (value) params.set(key, value);
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

// ---------- Rendering: tiles, notes, tables ----------

let latest = { stats: null, sessions: [] };

function renderTiles(stats, startingBankroll) {
  $('t-profit').textContent = money(stats.totalProfit, { sign: true });
  $('t-profit').className = 'tile-value' + (stats.totalProfit > 0 ? ' up' : stats.totalProfit < 0 ? ' down' : '');
  $('t-profit-sub').textContent = stats.sessions
    ? `${stats.sessions} session${stats.sessions === 1 ? '' : 's'} · ${stats.totalHours} hours · won ${stats.winningSessions} (${stats.winningPercent}%)`
    : 'No sessions yet';

  $('t-rate').textContent = perHour(stats.winRate, { sign: true });
  $('t-ci').textContent = stats.ci95
    ? `95% CI: ${perHour(stats.ci95.low, { sign: true })} to ${perHour(stats.ci95.high, { sign: true })}`
    : 'Confidence interval needs 2+ sessions';

  $('t-sd').textContent = stats.stdDev === null ? '–' : perHour(stats.stdDev);

  $('t-ror').textContent = percent(stats.riskOfRuin);
  $('t-ror-sub').textContent = stats.riskOfRuin === null
    ? (startingBankroll === null ? 'Set your bankroll below' : 'Needs 2+ sessions')
    : `Chance of losing your ${money(stats.bankroll)} bankroll`;

  const note = $('stats-note');
  note.hidden = !stats.notes;
  note.textContent = stats.notes || '';
  if (stats.ci95 && stats.ci95.low < 0 && stats.ci95.high > 0) {
    note.hidden = false;
    note.textContent = 'Your confidence interval includes $0/hr, so the sample is still too small to say whether you are a winning player. Keep logging sessions.';
  }
}

function renderBankroll(stats, startingBankroll) {
  if (document.activeElement !== $('b-start')) $('b-start').value = startingBankroll ?? '';
  $('b-current').textContent = stats.bankroll === null ? 'Set a starting bankroll' : money(stats.bankroll);

  const check = stats.bankrollCheck;
  const box = $('b-check');
  box.replaceChildren();
  if (!check) {
    box.textContent = stats.bankroll === null ? '–' : 'Log a session to compare against your stakes';
    return;
  }
  const labels = { healthy: '✓ Healthy', ok: '! Enough, but thin', short: '✕ Too small for these stakes' };
  const pill = document.createElement('span');
  pill.className = `check-pill ${check.status}`;
  pill.textContent = labels[check.status];
  const detail = document.createElement('div');
  detail.className = 'muted';
  detail.textContent = `${check.buyIns} buy-ins of ${money(check.buyIn)} at ${check.stakes} (aim for ${check.recommendedMin}–${check.recommendedComfortable}+)`;
  box.append(pill, detail);
}

function cell(row, text, className) {
  const td = document.createElement('td');
  td.textContent = text;
  if (className) td.className = className;
  row.append(td);
  return td;
}

function renderStakes(byStakes) {
  const body = $('stakes-table').querySelector('tbody');
  body.replaceChildren();
  $('stakes-panel').hidden = byStakes.length < 2;
  for (const s of byStakes) {
    const row = document.createElement('tr');
    cell(row, s.gameType === 'cash' ? 'Cash' : 'Tournament');
    cell(row, s.stakes);
    cell(row, s.sessions, 'num');
    cell(row, s.hours, 'num');
    cell(row, money(s.profit, { sign: true }), 'num ' + (s.profit >= 0 ? 'up' : 'down'));
    cell(row, perHour(s.winRate, { sign: true }), 'num');
    body.append(row);
  }
}

function renderSessions(sessions) {
  const body = $('session-table').querySelector('tbody');
  body.replaceChildren();
  $('session-count').textContent = sessions.length ? `(${sessions.length})` : '';
  $('table-empty').hidden = sessions.length > 0;
  for (const s of sessions) {
    const row = document.createElement('tr');
    cell(row, longDate(s.date));
    cell(row, s.gameType === 'cash' ? 'Cash' : 'Tournament');
    cell(row, s.stakes);
    const where = cell(row, s.location);
    if (s.notes) {
      // Notes are shown as plain text (textContent), so a note can never run as code.
      const note = document.createElement('div');
      note.className = 'session-note';
      note.textContent = s.notes;
      where.append(note);
      where.title = s.notes;
    }
    cell(row, s.hours, 'num');
    cell(row, money(s.buyIn), 'num');
    cell(row, money(s.cashOut), 'num');
    cell(row, money(s.profit, { sign: true }), 'num ' + (s.profit >= 0 ? 'up' : 'down'));
    cell(row, perHour(Math.round((s.profit / s.hours) * 100) / 100, { sign: true }), 'num');

    const actions = cell(row, '');
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-ghost btn-small';
    del.textContent = 'Delete';
    // Two clicks to delete, so a slip of the mouse can't erase a session.
    del.addEventListener('click', async () => {
      if (del.dataset.armed !== 'yes') {
        del.dataset.armed = 'yes';
        del.textContent = 'Confirm';
        setTimeout(() => { del.dataset.armed = ''; del.textContent = 'Delete'; }, 4000);
        return;
      }
      const result = await api('DELETE', `/api/bankroll/sessions/${encodeURIComponent(s.id)}`);
      if (result.ok) refresh();
    });
    actions.append(del);
    body.append(row);
  }
}

// ---------- The bankroll graph (hand-drawn SVG) ----------

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(name, attrs = {}, parent) {
  const el = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (parent) parent.append(el);
  return el;
}

// Round axis steps: 1, 2, 2.5, or 5 × 10^n.
function niceTicks(min, max, count = 5) {
  const span = max - min || 1;
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw);
  // Start at or below the lowest value and end at or above the highest, so no mark leaves the plot.
  const first = Math.floor(min / step) * step;
  const last = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = first; v <= last + step * 0.001; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}

function compactMoney(n) {
  const abs = Math.abs(n);
  const text = abs >= 1000 ? `$${(abs / 1000).toFixed(abs % 1000 ? 1 : 0)}k` : `$${abs % 1 ? abs.toFixed(2) : abs}`;
  return n < 0 ? `−${text}` : n > 0 ? `+${text}` : '$0';
}

function drawChart(series) {
  const svg = $('chart');
  const tip = $('chart-tip');
  svg.replaceChildren();
  tip.hidden = true;
  $('chart-empty').hidden = series.length > 0;
  svg.style.display = series.length ? '' : 'none';
  if (!series.length) return;

  const width = Math.max(300, $('chart-wrap').clientWidth);
  const height = width < 520 ? 240 : 300;
  const m = { top: 24, right: width < 520 ? 52 : 72, bottom: 34, left: width < 520 ? 48 : 60 };
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);

  const values = series.flatMap((p) => [p.cumulative, p.profit]);
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values));
  const yMin = ticks[0];
  const yMax = ticks[ticks.length - 1];
  const plotW = width - m.left - m.right;
  const plotH = height - m.top - m.bottom;
  const band = plotW / series.length;
  const x = (i) => m.left + band * (i + 0.5);
  const y = (v) => m.top + ((yMax - v) / (yMax - yMin || 1)) * plotH;

  // Grid and y-axis labels (recessive)
  const grid = svgEl('g', { class: 'grid' }, svg);
  for (const t of ticks) {
    svgEl('line', { x1: m.left, x2: width - m.right, y1: y(t), y2: y(t), class: t === 0 ? 'zero' : '' }, grid);
    const label = svgEl('text', { x: m.left - 8, y: y(t) + 4, 'text-anchor': 'end', class: 'axis-label' }, grid);
    label.textContent = compactMoney(t);
  }

  // Bars: each session's result, from the $0 line up (won) or down (lost)
  const barW = Math.max(3, Math.min(26, band * 0.55));
  const bars = svgEl('g', { class: 'bars' }, svg);
  series.forEach((p, i) => {
    const top = Math.min(y(p.profit), y(0));
    const h = Math.max(1, Math.abs(y(p.profit) - y(0)));
    const r = Math.min(4, barW / 2, h);
    const left = x(i) - barW / 2;
    // Rounded only on the data end; square where it meets the $0 line.
    const d = p.profit >= 0
      ? `M${left},${top + h} V${top + r} Q${left},${top} ${left + r},${top} H${left + barW - r} Q${left + barW},${top} ${left + barW},${top + r} V${top + h} Z`
      : `M${left},${top} V${top + h - r} Q${left},${top + h} ${left + r},${top + h} H${left + barW - r} Q${left + barW},${top + h} ${left + barW},${top + h - r} V${top} Z`;
    svgEl('path', { d, class: 'bar' }, bars);
  });

  // Line: running total
  const line = series.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.cumulative)}`).join(' ');
  svgEl('path', { d: line, class: 'total-line' }, svg);
  const last = series[series.length - 1];
  svgEl('circle', { cx: x(series.length - 1), cy: y(last.cumulative), r: 4.5, class: 'total-dot' }, svg);
  const endLabel = svgEl('text', { x: x(series.length - 1) + 9, y: y(last.cumulative) + 4, class: 'end-label' }, svg);
  endLabel.textContent = compactMoney(last.cumulative);

  // X-axis dates: as many as fit without crowding
  const every = Math.max(1, Math.ceil(series.length / Math.floor(plotW / 64)));
  series.forEach((p, i) => {
    if (i % every && i !== series.length - 1) return;
    if (i !== series.length - 1 && series.length - 1 - i < every) return; // keep the last label clear
    const t = svgEl('text', { x: x(i), y: height - 10, 'text-anchor': 'middle', class: 'axis-label' }, svg);
    t.textContent = shortDate(p.date);
  });

  // Hover: a crosshair and a tooltip for whichever session is nearest
  const cross = svgEl('line', { y1: m.top, y2: height - m.bottom, class: 'crosshair', visibility: 'hidden' }, svg);
  const focus = svgEl('circle', { r: 5, class: 'total-dot focus', visibility: 'hidden' }, svg);
  const hit = svgEl('rect', { x: m.left, y: m.top, width: plotW, height: plotH, class: 'hit' }, svg);

  const show = (clientX) => {
    const box = svg.getBoundingClientRect();
    const i = Math.max(0, Math.min(series.length - 1, Math.floor((clientX - box.left - m.left) / band)));
    const p = series[i];
    cross.setAttribute('x1', x(i));
    cross.setAttribute('x2', x(i));
    cross.setAttribute('visibility', 'visible');
    focus.setAttribute('cx', x(i));
    focus.setAttribute('cy', y(p.cumulative));
    focus.setAttribute('visibility', 'visible');
    tip.replaceChildren();
    const title = document.createElement('strong');
    title.textContent = longDate(p.date);
    const r1 = document.createElement('div');
    r1.textContent = `Session: ${money(p.profit, { sign: true })}`;
    const r2 = document.createElement('div');
    r2.textContent = `Running total: ${money(p.cumulative, { sign: true })}`;
    tip.append(title, r1, r2);
    tip.hidden = false;
    const tipX = x(i) + 14 + tip.offsetWidth > width ? x(i) - 14 - tip.offsetWidth : x(i) + 14;
    tip.style.left = `${tipX}px`;
    tip.style.top = `${Math.max(0, y(p.cumulative) - tip.offsetHeight / 2)}px`;
  };
  const hide = () => {
    cross.setAttribute('visibility', 'hidden');
    focus.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };
  hit.addEventListener('pointermove', (e) => show(e.clientX));
  hit.addEventListener('pointerdown', (e) => show(e.clientX));
  hit.addEventListener('pointerleave', hide);
}

// ---------- Load everything ----------

async function refresh() {
  const query = filterQuery();
  const [statsRes, listRes] = await Promise.all([
    api('GET', `/api/bankroll/stats${query}`),
    api('GET', `/api/bankroll/sessions${query}`),
  ]);
  if (!statsRes.ok || !listRes.ok) return;
  latest = { stats: statsRes.data.stats, sessions: listRes.data.sessions };
  renderTiles(latest.stats, statsRes.data.startingBankroll);
  renderBankroll(latest.stats, statsRes.data.startingBankroll);
  renderStakes(latest.stats.byStakes);
  renderSessions(latest.sessions);
  drawChart(latest.stats.series);
}

async function init() {
  const me = await api('GET', '/api/auth/me');
  if (!me.ok) return;
  $('nav-user').textContent = '@' + me.data.user.username;
  $('stats-page').hidden = false;
  $('s-date').value = new Date().toLocaleDateString('en-CA'); // today, as YYYY-MM-DD
  await refresh();
}

// ---------- Forms ----------

const fieldIds = { date: 's-date', gameType: 's-game', stakes: 's-stakes', location: 's-location', buyIn: 's-buyin', cashOut: 's-cashout', hours: 's-hours', notes: 's-notes' };

function showMessage(id, text, type = 'success') {
  const box = $(id);
  box.textContent = text;
  box.classList.toggle('error', type === 'error');
  box.classList.toggle('show', Boolean(text));
}

$('log-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  for (const id of Object.values(fieldIds)) {
    $(id + '-error').textContent = '';
    $(id).classList.remove('invalid');
  }
  showMessage('log-message', '');
  const body = {};
  for (const [name, id] of Object.entries(fieldIds)) body[name] = $(id).value.trim();

  const button = event.submitter || $('log-form').querySelector('button');
  button.disabled = true;
  const result = await api('POST', '/api/bankroll/sessions', body);
  button.disabled = false;

  if (result.ok) {
    for (const id of ['s-buyin', 's-cashout', 's-hours', 's-notes']) $(id).value = '';
    const p = result.data.session.profit;
    showMessage('log-message', `Saved: ${money(p, { sign: true })} at ${result.data.session.stakes}.`);
    refresh();
  } else {
    for (const [name, message] of Object.entries(result.data.fields || {})) {
      if (!fieldIds[name]) continue;
      $(fieldIds[name] + '-error').textContent = message;
      $(fieldIds[name]).classList.add('invalid');
    }
    showMessage('log-message', result.data.error || 'Could not save the session.', 'error');
  }
});

$('bankroll-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = $('b-start').value.trim();
  const result = await api('PUT', '/api/bankroll/settings', { startingBankroll: value });
  $('b-start-error').textContent = result.ok ? '' : 'Enter an amount in dollars.';
  showMessage('bankroll-message', result.ok ? 'Bankroll saved.' : result.data.error || 'Could not save.', result.ok ? 'success' : 'error');
  if (result.ok) {
    $('b-start').blur();
    refresh();
  }
});

let filterTimer;
$('filters').addEventListener('input', () => {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(refresh, 250);
});
$('filters').addEventListener('submit', (e) => e.preventDefault());
$('f-clear').addEventListener('click', () => {
  $('filters').reset();
  refresh();
});

$('logout-button').addEventListener('click', async () => {
  await api('POST', '/api/auth/logout');
  window.location.href = 'login.html';
});

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => latest.stats && drawChart(latest.stats.series), 150);
});

init();
