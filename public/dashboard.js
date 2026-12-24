'use strict';

// Dashboard frontend. This file is a normal .js file, not a string inside
// index.js, so regex and newline errors cannot break it again.

const $ = (id) => document.getElementById(id);

let signingIn = false;
let sendingChat = false;
let statusTimer = null;
let chatTimer = null;
let viewerFrameUrl = '';
let lastStatus = null;

function showLogin(message) {
  $('panel').classList.add('hidden');
  $('login').classList.remove('hidden');
  if (message) $('loginError').textContent = message;
  stopTimers();
}

function showPanel() {
  $('login').classList.add('hidden');
  $('panel').classList.remove('hidden');
  $('loginError').textContent = '';
  startTimers();
  refresh();
  refreshChat();
}

function stopTimers() {
  if (statusTimer) clearInterval(statusTimer);
  if (chatTimer) clearInterval(chatTimer);
  statusTimer = null;
  chatTimer = null;
}

function startTimers() {
  stopTimers();
  statusTimer = setInterval(refresh, 5000);
  chatTimer = setInterval(refreshChat, 4000);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }

  return data;
}

function setViewerState(state, message) {
  const overlay = $('viewerOverlay');
  const pill = $('viewerPill');
  const note = $('viewerNote');

  pill.textContent = state;
  pill.className = 'pill' + (state === 'live' ? ' online' : state === 'starting' ? ' warn' : '');

  if (message) note.textContent = message;

  overlay.classList.toggle('hidden', state === 'live');

  if (state !== 'live') {
    $('viewerMessage').textContent = message || 'The live viewer is not running.';
  }
}

function updateViewer(status) {
  const viewer = status.viewer || {};

  if (!viewer.running) {
    viewerFrameUrl = '';
    if ($('viewerFrame').getAttribute('src') !== 'about:blank') {
      $('viewerFrame').setAttribute('src', 'about:blank');
    }

    if (viewer.error) {
      setViewerState('error', `The live viewer could not start: ${viewer.error}`);
    } else if (status.state !== 'online') {
      setViewerState('offline', 'Connect the bot and wait until it is online to see the live view.');
    } else {
      setViewerState('starting', 'The live viewer is starting. This can take a few seconds.');
    }
    return;
  }

  const url = viewer.path || '/live/';

  if (viewerFrameUrl !== url) {
    viewerFrameUrl = url;
    $('viewerFrame').setAttribute('src', url);
    setViewerState('starting', 'Loading the 3D world. The first view can take a few seconds.');
    return;
  }

  if (viewer.clients > 0) {
    setViewerState('live', 'Live view is connected. Drag to rotate, scroll to zoom.');
    return;
  }

  setViewerState(
    'starting',
    'Waiting for the 3D view connection. If this stays, reload the page or check the server log.'
  );
}

function renderStatus(status) {
  lastStatus = status;

  const survival = status.survival || {};
  const health = status.health ?? survival.health;
  const food = status.food ?? survival.food;

  $('status').textContent =
    'Status: ' + status.state +
    '\nBot: ' + (status.username || 'not configured') +
    '\nServer: ' + (status.server || 'not configured') +
    (status.lastError ? '\nNote: ' + status.lastError : '') +
    (status.verification ? '\nVerification: ' + status.verification : '');

  $('stState').textContent = status.state || '—';
  $('stUser').textContent = status.username || '—';
  $('stServer').textContent = status.server || '—';

  const position = status.position;
  $('stPosition').textContent = position
    ? `${Math.floor(position.x)}, ${Math.floor(position.y)}, ${Math.floor(position.z)}`
    : '—';

  const direction = status.direction;
  $('stDirection').textContent = direction
    ? `yaw ${direction.yaw}°, pitch ${direction.pitch}°`
    : '—';

  $('stHealth').textContent = health === null || health === undefined ? '—' : `${health}/20`;
  $('stFood').textContent = food === null || food === undefined ? '—' : `${food}/20`;
  $('stDimension').textContent = status.dimension || '—';

  if (survival.autoEat !== undefined) $('autoEatToggle').checked = !!survival.autoEat;
  if (survival.autoArmor !== undefined) $('autoArmorToggle').checked = !!survival.autoArmor;

  updateViewer(status);
}

async function refresh() {
  if ($('panel').classList.contains('hidden')) return;

  try {
    const status = await api('/api/status');
    renderStatus(status);

    const build = await api('/api/schematic/status');
    if (build.progress) {
      $('buildStatus').textContent =
        `${build.progress.phase}: ${build.progress.completed}/${build.progress.total} blocks; cleared ${build.progress.cleared || 0}.`;
    }

    const activity = await api('/api/activity');
    $('activity').textContent =
      activity.items.map((item) => `[${item.at}] ${item.message}`).join('\n') ||
      'Waiting for activity…';
  } catch (error) {
    if (error.status === 401) showLogin('Your session ended. Sign in again.');
    else $('actionError').textContent = error.message;
  }
}

function renderChat(messages) {
  const log = $('chatLog');

  if (!messages.length) {
    log.textContent = 'No chat yet.';
    return;
  }

  log.textContent = '';
  for (const line of messages) {
    const row = document.createElement('div');
    const who = line.type === 'out' ? 'you' : line.username;
    row.textContent = `[${new Date(line.at).toLocaleTimeString()}] ${who}: ${line.text}`;
    log.appendChild(row);
  }

  log.scrollTop = log.scrollHeight;
}

async function refreshChat() {
  if ($('panel').classList.contains('hidden')) return;

  try {
    const data = await api('/api/chat');
    renderChat(data.messages || []);
  } catch (error) {
    if (error.status === 401) showLogin('Your session ended. Sign in again.');
  }
}

async function sendChat(event) {
  if (event) event.preventDefault();
  if (sendingChat) return;

  const input = $('chatInput');
  const status = $('chatStatus');
  const button = $('chatSendBtn');
  const message = input.value.trim();

  if (!message) {
    status.textContent = 'Type a message first.';
    return;
  }

  sendingChat = true;
  input.disabled = true;
  button.disabled = true;
  button.textContent = 'Sending…';
  status.textContent = '';

  try {
    const data = await api('/api/chat/send', {
      method: 'POST',
      body: JSON.stringify({ message }),
    });

    input.value = '';
    status.textContent = data.result || 'Message sent.';
    await refreshChat();
  } catch (error) {
    status.textContent = error.message;
    if (error.status === 401) showLogin('Your session ended. Sign in again.');
  } finally {
    sendingChat = false;
    input.disabled = false;
    button.disabled = false;
    button.textContent = 'Send';
  }
}

$('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (signingIn) return;

  const button = $('loginBtn');
  const error = $('loginError');
  const password = $('password').value;

  if (!password) {
    error.textContent = 'Enter the dashboard password.';
    return;
  }

  signingIn = true;
  error.textContent = 'Signing in…';
  button.disabled = true;
  button.textContent = 'Signing in…';

  try {
    await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });

    $('password').value = '';
    showPanel();
  } catch (requestError) {
    error.textContent = requestError.message;
  } finally {
    signingIn = false;
    button.disabled = false;
    button.textContent = 'Sign in';
  }
});

$('connectBtn').onclick = async () => {
  try {
    await api('/api/connect', { method: 'POST' });
    await refresh();
  } catch (error) {
    $('actionError').textContent = error.message;
  }
};

$('disconnectBtn').onclick = async () => {
  try {
    await api('/api/disconnect', { method: 'POST' });
    await refresh();
  } catch (error) {
    $('actionError').textContent = error.message;
  }
};

$('taskBtn').onclick = async () => {
  const el = $('actionError');
  el.textContent = 'Running…';

  try {
    const data = await api('/api/task', {
      method: 'POST',
      body: JSON.stringify({ task: $('taskInput').value }),
    });

    el.textContent = data.result;
    $('taskInput').value = '';
    refresh();
  } catch (error) {
    el.textContent = error.message;
  }
};

$('taskInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('taskBtn').click();
});

async function sendServerCommand() {
  const el = $('actionError');
  const input = $('serverCommand');
  el.textContent = 'Sending…';

  try {
    const data = await api('/api/minecraft-command', {
      method: 'POST',
      body: JSON.stringify({ command: input.value }),
    });

    el.textContent = data.result;
    input.value = '';
    refresh();
  } catch (error) {
    el.textContent = error.message;
  }
}

$('serverCommandBtn').onclick = sendServerCommand;

$('serverCommand').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') sendServerCommand();
});

$('saveSurvivalBtn').onclick = async () => {
  const status = $('survivalSettingsStatus');

  try {
    const data = await api('/api/survival/settings', {
      method: 'POST',
      body: JSON.stringify({
        autoEat: $('autoEatToggle').checked,
        autoArmor: $('autoArmorToggle').checked,
      }),
    });

    status.textContent =
      'Saved. Auto-eat: ' + (data.settings.autoEat ? 'ON' : 'OFF') +
      ' | Auto-armor: ' + (data.settings.autoArmor ? 'ON' : 'OFF');
  } catch (error) {
    status.textContent = error.message;
  }
};

$('uploadSchematicBtn').onclick = async () => {
  const file = $('schematicFile').files[0];
  const status = $('buildStatus');

  if (!file) {
    status.textContent = 'Choose a .schem or .schematic file first.';
    return;
  }

  status.textContent = 'Uploading and reading schematic…';

  try {
    const response = await fetch('/api/schematic/upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
      },
      body: file,
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Upload failed');

    status.textContent =
      data.summary.filename + ': ' + data.summary.total + ' blocks, size ' +
      data.summary.size.x + '×' + data.summary.size.y + '×' + data.summary.size.z +
      '. Materials: ' + data.summary.materials.map((m) => m.name + ' ×' + m.count).join(', ');
  } catch (error) {
    status.textContent = error.message;
  }
};

function parseCoordLine(value, label) {
  const parts = String(value || '').trim().split(',').map((part) => Number(part.trim()));

  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) {
    throw new Error(label + ' must be x,y,z using whole numbers.');
  }

  return { x: parts[0], y: parts[1], z: parts[2] };
}

function parseCoordLines(value, label) {
  const lines = String(value || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  if (!lines.length) throw new Error('Provide at least one ' + label.toLowerCase() + ' coordinate.');
  if (lines.length > 20) throw new Error('Maximum 20 ' + label.toLowerCase() + ' coordinates are allowed.');

  const seen = new Set();

  return lines.map((line, index) => {
    const position = parseCoordLine(line, label + ' line ' + (index + 1));
    const key = position.x + ',' + position.y + ',' + position.z;

    if (seen.has(key)) throw new Error(label + ' contains duplicate coordinate ' + key + '.');
    seen.add(key);
    return position;
  });
}

$('startBuildBtn').onclick = async () => {
  const read = (id) => Number($(id).value);
  const status = $('buildStatus');

  try {
    const anchors = ['buildX', 'buildY', 'buildZ'];
    if (anchors.some((id) => $(id).value.trim() === '')) {
      throw new Error('Fill in the three build anchor coordinates.');
    }

    const materialChests = $('materialChests').value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, index) => parseCoordLine(line, 'Material chest line ' + (index + 1)));

    const toolsChests = parseCoordLines($('toolsChests').value, 'Tools chest');
    const temporaryChests = parseCoordLines($('tempChests').value, 'Temporary-block chest');

    status.textContent = 'Preparing tools, checking chests and clearing the footprint…';

    const data = await api('/api/schematic/build', {
      method: 'POST',
      body: JSON.stringify({
        anchor: { x: read('buildX'), y: read('buildY'), z: read('buildZ') },
        materialChests,
        toolsChests,
        temporaryChests,
        temporaryBlock: $('temporaryBlock').value.trim(),
        delayMs: read('placementDelay'),
        clearArea: true,
      }),
    });

    status.textContent = data.result;
  } catch (error) {
    status.textContent = error.message;
  }
};

$('stopBuildBtn').onclick = async () => {
  const status = $('buildStatus');

  try {
    const data = await api('/api/schematic/stop', { method: 'POST' });
    status.textContent = data.result;
  } catch (error) {
    status.textContent = error.message;
  }
};

async function sendOwnerTpa(action) {
  const status = $('tpaStatus');

  try {
    const data = await api('/api/tpa', {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
    status.textContent = data.result;
  } catch (error) {
    status.textContent = error.message;
  }
}

$('tpaOwnerBtn').onclick = () => sendOwnerTpa('tpa');
$('tpahereOwnerBtn').onclick = () => sendOwnerTpa('tpahere');
$('tpaCancelBtn').onclick = () => sendOwnerTpa('cancel');

$('chatForm').addEventListener('submit', sendChat);

$('chatInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendChat();
  }
});

$('logoutBtn').onclick = async () => {
  try {
    await api('/api/logout', { method: 'POST' });
  } catch (error) {
    // The session is gone either way, so the panel must close.
  }

  stopTimers();
  viewerFrameUrl = '';
  $('viewerFrame').setAttribute('src', 'about:blank');
  showLogin('You signed out.');
};

// The overlay clears itself as soon as the socket reports a connection.
$('viewerFrame').addEventListener('load', () => {
  if (lastStatus?.viewer?.running && viewerFrameUrl) {
    setViewerState('starting', 'The viewer page loaded. Waiting for the 3D connection…');
  }
});

async function boot() {
  try {
    const session = await api('/api/session');
    if (session.authenticated) showPanel();
    else showLogin('');
  } catch (error) {
    showLogin('The dashboard is not reachable. Check the server log.');
  }
}

boot();
