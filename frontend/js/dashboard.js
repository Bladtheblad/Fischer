// Fischer — dashboard. Only shown to logged-in users: asks the API who is
// logged in, and sends anyone without a valid session back to the login page.

async function loadDashboard() {
  let res;
  try {
    res = await fetch('/api/auth/me', { credentials: 'same-origin' });
  } catch {
    document.body.insertAdjacentHTML('afterbegin',
      '<p class="banner error">Can\'t reach the server. Check that the back-end VM is running.</p>');
    return;
  }

  if (res.status === 401) {
    window.location.replace('login.html');
    return;
  }

  const { user } = await res.json();
  document.getElementById('first-name').textContent = user.firstName;
  document.getElementById('nav-user').textContent = '@' + user.username;
  document.getElementById('account-name').textContent = `${user.firstName} ${user.lastName}`;
  document.getElementById('account-username').textContent = user.username;
  document.getElementById('account-email').textContent = user.email;
  document.getElementById('account-since').textContent = new Date(user.createdAt).toLocaleDateString(undefined, {
    year: 'numeric', month: 'long', day: 'numeric',
  });
  document.getElementById('dashboard').hidden = false;
  showMfaState(user.mfaEnabled);
}

// ---------- Two-step verification panel ----------

const mfaPanels = {
  off: document.getElementById('mfa-off'),
  setup: document.getElementById('mfa-setup'),
  on: document.getElementById('mfa-on'),
};

function showPanel(name) {
  for (const [key, el] of Object.entries(mfaPanels)) el.hidden = key !== name;
}

function showMfaState(enabled) {
  const pill = document.getElementById('mfa-status');
  pill.textContent = enabled ? 'On' : 'Off';
  pill.classList.toggle('on', enabled);
  showPanel(enabled ? 'on' : 'off');
}

function panelMessage(text, type = 'success') {
  const box = document.getElementById('mfa-panel-message');
  box.textContent = text;
  box.classList.toggle('error', type === 'error');
  box.classList.toggle('show', Boolean(text));
}

function fieldError(id, message) {
  document.getElementById(id + '-error').textContent = message;
  document.getElementById(id).classList.toggle('invalid', Boolean(message));
}

async function apiPost(url, body = {}) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, data: { error: "Can't reach the server." } };
  }
}

// Reads a 6-digit code from an input, or shows an error and returns null.
function readCodeInput(id) {
  const code = document.getElementById(id).value.replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) {
    fieldError(id, 'Enter the 6 digits from your app.');
    return null;
  }
  fieldError(id, '');
  return code;
}

document.getElementById('mfa-start').addEventListener('click', async () => {
  panelMessage('');
  const result = await apiPost('/api/auth/mfa/setup');
  if (!result.ok) return panelMessage(result.data.error || 'Could not start setup.', 'error');
  // Show the key in groups of 4 so it's easier to type into the app.
  document.getElementById('mfa-secret').textContent = result.data.secret.match(/.{1,4}/g).join(' ');
  document.getElementById('mfa-secret').dataset.secret = result.data.secret;
  showPanel('setup');
  document.getElementById('mfa-setup-code').focus();
});

document.getElementById('mfa-copy').addEventListener('click', async () => {
  const secret = document.getElementById('mfa-secret').dataset.secret;
  try {
    await navigator.clipboard.writeText(secret);
    document.getElementById('mfa-copy').textContent = 'Copied';
  } catch {
    document.getElementById('mfa-copy').textContent = 'Select and copy';
  }
});

document.getElementById('mfa-cancel').addEventListener('click', () => {
  panelMessage('');
  showMfaState(false);
});

mfaPanels.setup.addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = readCodeInput('mfa-setup-code');
  if (!code) return;
  const result = await apiPost('/api/auth/mfa/enable', { code });
  if (result.ok) {
    document.getElementById('mfa-setup-code').value = '';
    showMfaState(true);
    panelMessage('Two-step verification is on. You\'ll need a code from your app next time you log in.');
  } else {
    panelMessage(result.data.error || 'That code didn\'t work.', 'error');
  }
});

mfaPanels.on.addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = readCodeInput('mfa-off-code');
  if (!code) return;
  const result = await apiPost('/api/auth/mfa/disable', { code });
  if (result.ok) {
    document.getElementById('mfa-off-code').value = '';
    showMfaState(false);
    panelMessage('Two-step verification is off.');
  } else {
    panelMessage(result.data.error || 'That code didn\'t work.', 'error');
  }
});

document.getElementById('logout-button').addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    window.location.href = 'login.html';
  }
});

loadDashboard();
