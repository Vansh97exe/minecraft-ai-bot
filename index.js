'use strict';

require('dotenv').config();
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const session = require('express-session');
const { loadConfig } = require('./src/config');
const { createBot, createLogger } = require('./src/bot');
const { createTaskPlanner } = require('./src/task-planner');
const { isRestrictedPlayerCommand } = require('./src/tpa-policy');
const { createLiveProxy } = require('./src/live-proxy');
const { startLiveViewer } = require('./src/live-viewer');
const { createChatLog, looksLikeVerification, MAX_TEXT } = require('./src/chat-log');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const dashboardPassword = process.env.DASHBOARD_PASSWORD || '';
const sessionSecret = process.env.SESSION_SECRET || '';
const PUBLIC_DIR = path.join(__dirname, 'public');
const VIEWER_ENABLED = (process.env.VIEWER_ENABLED || 'true').trim().toLowerCase() !== 'false';
const VIEWER_VIEW_DISTANCE = Math.min(16, Math.max(2, Number(process.env.VIEWER_VIEW_DISTANCE || 6) || 6));
const CHAT_SEND_INTERVAL_MS = 1500;

if (dashboardPassword.length < 8 || sessionSecret.length < 32) {
  console.error('Set DASHBOARD_PASSWORD (at least 8 characters) and SESSION_SECRET (at least 32 characters).');
  process.exit(1);
}

// Only trust a proxy when you set TRUST_PROXY. On a plain VM with a direct
// connection, trusting headers would let a caller fake its IP address and
// bypass the login rate limit.
const trustProxy = (process.env.TRUST_PROXY || 'false').trim().toLowerCase();
if (trustProxy && trustProxy !== 'false') {
  const hops = Number(trustProxy);
  app.set('trust proxy', Number.isInteger(hops) ? hops : trustProxy);
}
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});
app.use(express.json({ limit: '10kb' }));

// A bad JSON body must answer with JSON, not an HTML error page.
app.use((err, _req, res, next) => {
  if (err?.type === 'entity.parse.failed' || err?.status === 400) {
    return res.status(400).json({ error: 'Invalid request body.' });
  }
  return next(err);
});

const sessionMiddleware = session({
  name: 'mc-companion.sid',
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    // Secure only when the request is HTTPS. Behind nginx or Caddy, set
    // TRUST_PROXY=1 so the forwarded protocol is read.
    secure: 'auto',
    maxAge: 8 * 60 * 60 * 1000
  }
});
app.use(sessionMiddleware);

let active = null;
let state = 'offline';
let lastError = null;
let verificationNote = null;
let reconnectEnabled = false;
let reconnectTimer = null;
let reconnectAttempts = 0;
let stopping = false;
let config = null;
let logger = console;
let lastServerCommandAt = 0;

// Live viewer state. The viewer runs on a private local port and is reached
// through this server at /live/.
let viewer = null;
let viewerError = null;
let viewerClients = 0;

const chatLog = createChatLog({ limit: 200 });

const activity = [];

function addActivity(message) {
  activity.push({
    at: new Date().toISOString(),
    message: String(message).slice(0, 500)
  });
  if (activity.length > 100) activity.shift();
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function degrees(radians) {
  const value = Math.round((Number(radians || 0) * 180) / Math.PI);
  return ((value % 360) + 360) % 360;
}

function publicStatus() {
  const bot = active?.bot;
  const entity = bot?.entity;

  return {
    state,
    username: process.env.BOT_USERNAME || null,
    server: process.env.MC_HOST
      ? `${process.env.MC_HOST}:${process.env.MC_PORT || '25565'}`
      : null,
    lastError,
    verification: verificationNote,
    health: bot?.health ?? null,
    food: bot?.food ?? null,
    position: entity ? entity.position.floored() : null,
    direction: entity
      ? { yaw: degrees(entity.yaw), pitch: degrees(entity.pitch) }
      : null,
    dimension: bot?.game?.dimension ?? null,
    viewer: {
      enabled: VIEWER_ENABLED,
      running: !!viewer,
      path: '/live/',
      viewDistance: VIEWER_VIEW_DISTANCE,
      clients: viewerClients,
      error: viewerError,
    },
    build: active?.getRuntime?.()?.builder?.getProgress?.() || null,
    survival: active?.getRuntime?.()?.survival?.getStatus?.() || null
  };
}

function stopViewer() {
  if (viewer) {
    try { viewer.close(); } catch (err) { console.error('Viewer close failed:', err?.message || err); }
  }
  viewer = null;
  viewerClients = 0;
}

async function startViewerFor(created) {
  if (!VIEWER_ENABLED) return;

  viewerError = null;

  try {
    const started = await startLiveViewer(created.bot, {
      logger,
      viewDistance: VIEWER_VIEW_DISTANCE,
      prefix: '/live',
    });

    // The bot may have left while the viewer was starting.
    if (active !== created) {
      started.close();
      return;
    }

    viewer = started;
    viewerClients = 0;
    addActivity('Live viewer is ready at /live/.');
  } catch (err) {
    viewerError = err?.message || 'The live viewer could not start.';
    addActivity(`Live viewer error: ${viewerError}`);
    logger.warn(`Live viewer error: ${viewerError}`);
  }
}

function scheduleReconnect() {
  if (!reconnectEnabled || reconnectTimer || stopping) return;

  const delay = Math.min(60000, 5000 * (2 ** Math.min(reconnectAttempts, 4)));
  reconnectAttempts++;
  state = 'reconnecting';

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startBot();
  }, delay);

  if (reconnectTimer.unref) reconnectTimer.unref();
}

function startBot() {
  if (active || ['connecting', 'logging-in', 'online'].includes(state)) return;

  try {
    config = loadConfig();
    logger = createLogger(config.logLevel);
    lastError = null;
    verificationNote = null;
    viewerError = null;
    state = 'connecting';

    const created = createBot(config, { logger });
    active = created;

    addActivity(`Connecting to ${config.host}:${config.port} as ${config.username}.`);

    const instance = created.bot;

    instance.on('login', () => {
      if (active === created) state = 'logging-in';
    });

    instance.on('spawn', () => {
      if (active !== created) return;
      state = 'online';
      addActivity('Bot spawned and is online.');
      reconnectAttempts = 0;
      lastError = null;
      startViewerFor(created);
    });

    // Incoming chat for the dashboard chat panel. The bot still ignores
    // commands from other players; this only shows what was said.
    instance.on('chat', (username, message) => {
      if (active !== created) return;
      chatLog.add({ username, text: message, type: 'chat' });
    });

    instance.on('whisper', (username, message) => {
      if (active !== created) return;
      chatLog.add({ username: `${username} (whisper)`, text: message, type: 'chat' });
    });

    // Report verification prompts (for example Sonar). Never try to solve them.
    instance.on('message', (jsonMsg) => {
      if (active !== created) return;
      const text = String(jsonMsg?.toString?.() || '');
      if (looksLikeVerification(text)) {
        verificationNote = `Server asked for verification: ${text.slice(0, 160)}`;
        chatLog.add({ username: 'server', text, type: 'system' });
      }
    });

    instance.on('end', (reason) => {
      if (active !== created) return;

      stopViewer();
      active = null;
      state = 'offline';
      addActivity(`Connection closed: ${String(reason || 'unknown')}`);

      if (!stopping && reason) {
        lastError = `Disconnected: ${String(reason).slice(0, 180)}`;
      }

      scheduleReconnect();
    });

    instance.on('kicked', (reason) => {
      if (active !== created) return;
      const text = String(reason ?? '');
      lastError = `Kicked: ${text.slice(0, 180)}`;
      if (looksLikeVerification(text)) {
        verificationNote = `Server asked for verification: ${text.slice(0, 160)}`;
      }
    });

    instance.on('error', (err) => {
      if (active !== created) return;
      lastError = err?.message || 'Minecraft connection error';
      addActivity(`Error: ${lastError}`);
    });

  } catch (err) {
    active = null;
    state = 'offline';
    lastError = err.message || 'Could not start bot';
    addActivity(`Start failed: ${lastError}`);
    console.error('Bot start failed:', lastError);
    scheduleReconnect();
  }
}

function stopBot() {
  reconnectEnabled = false;
  stopping = true;

  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;

  const old = active;
  active = null;
  state = 'offline';

  stopViewer();
  addActivity('Bot disconnected from dashboard.');

  if (old) {
    try {
      old.shutdown('dashboard disconnect');
    } catch (err) {
      console.error('Shutdown failed:', err.message);
    }
  }

  stopping = false;
}

function requireDashboard(req, res, next) {
  if (req.session?.authenticated === true) return next();
  return res.status(401).json({ error: 'Please sign in to the dashboard.' });
}

const loginAttempts = new Map();
const chatLastSent = new Map();

app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true });
});

// Dashboard page and its static files.
app.get('/', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use(express.static(PUBLIC_DIR, {
  index: false,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
  },
}));

// Live viewer proxy. Only signed-in dashboard users can reach it.
const liveProxy = createLiveProxy({
  logger: console,
  prefix: '/live',
  getPort: () => viewer?.port || null,
  isAuthenticated,
  onWsOpen(socket) {
    viewerClients++;
    socket.once('close', () => {
      viewerClients = Math.max(0, viewerClients - 1);
    });
  },
});

app.get('/live', requireDashboard, (req, res, next) => {
  // Express matches /live/ here too. Only the bare /live gets a redirect.
  if (req.path !== '/live') return next();
  res.redirect(302, '/live/');
});
app.use('/live', requireDashboard, (req, res) => liveProxy.handleHttp(req, res));

// Checks the session cookie on a raw WebSocket upgrade request.
function isAuthenticated(req, callback) {
  let finished = false;
  const finish = (ok) => {
    if (finished) return;
    finished = true;
    callback(ok);
  };

  try {
    const stub = {
      getHeader() { return undefined; },
      setHeader() {},
      writeHead() {},
      end() {},
      on() {},
      once() {},
      emit() {},
      removeListener() {},
      writableEnded: true,
    };
    sessionMiddleware(req, stub, () => finish(req.session?.authenticated === true));
  } catch {
    finish(false);
  }
}

app.get('/api/session', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ authenticated: req.session?.authenticated === true });
});

app.post('/api/login', (req, res) => {
  const key = req.ip || 'unknown';
  const now = Date.now();
  const attempts = loginAttempts.get(key) || { count: 0, until: 0 };

  if (attempts.until > now) {
    return res.status(429).json({ error: 'Too many attempts. Wait a few minutes.' });
  }

  if (!safeEqual(req.body?.password || '', dashboardPassword)) {
    attempts.count++;

    if (attempts.count >= 5) {
      attempts.count = 0;
      attempts.until = now + 5 * 60 * 1000;
    }

    loginAttempts.set(key, attempts);
    return res.status(401).json({ error: 'Incorrect password.' });
  }

  loginAttempts.delete(key);

  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'Could not create session.' });

    req.session.authenticated = true;
    req.session.save((saveErr) => {
      if (saveErr) return res.status(500).json({ error: 'Could not save dashboard session. Please try again.' });
      res.json({ ok: true });
    });
  });
});

app.post('/api/logout', requireDashboard, (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('mc-companion.sid');
    res.json({ ok: true });
  });
});

app.get('/api/status', requireDashboard, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(publicStatus());
});

app.post('/api/connect', requireDashboard, (_req, res) => {
  reconnectEnabled = true;
  stopping = false;
  reconnectAttempts = 0;
  startBot();

  res.json({ ok: true, status: publicStatus() });
});

app.post('/api/disconnect', requireDashboard, (_req, res) => {
  stopBot();
  res.json({ ok: true, status: publicStatus() });
});

app.get('/api/activity', requireDashboard, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: activity.slice(-60) });
});

// ---- Dashboard Minecraft chat ----

app.get('/api/chat', requireDashboard, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    messages: chatLog.lines(80),
    maxLength: MAX_TEXT,
    canSend: Boolean(active && state === 'online' && active.bot),
  });
});

app.post('/api/chat/send', requireDashboard, (req, res) => {
  if (!active || state !== 'online' || !active.bot) {
    return res.status(409).json({ error: 'Connect the bot and wait until it is online.' });
  }

  const raw = String(req.body?.message ?? '');
  const message = raw.trim();

  if (!message || message.length > MAX_TEXT) {
    return res.status(400).json({ error: `Enter a message from 1 to ${MAX_TEXT} characters.` });
  }

  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    return res.status(400).json({ error: 'Send one line of text only.' });
  }

  if (message.startsWith('/')) {
    return res.status(400).json({ error: 'This box sends normal chat only. Use the server command box for commands.' });
  }

  const now = Date.now();
  const key = req.ip || 'unknown';

  if (now - (chatLastSent.get(key) || 0) < CHAT_SEND_INTERVAL_MS) {
    return res.status(429).json({ error: 'Please wait a moment between chat messages.' });
  }

  chatLastSent.set(key, now);

  try {
    const sender = active.getRuntime?.()?.sender;
    if (sender) sender.chat(message);
    else active.bot.chat(message);

    chatLog.add({ username: 'you', text: message, type: 'out' });
    addActivity(`Dashboard chat sent: ${message.slice(0, 120)}`);

    res.json({ ok: true, result: 'Sent to Minecraft chat.' });
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Could not send the chat message.' });
  }
});

// Send a server command as the Minecraft bot.
app.post('/api/minecraft-command', requireDashboard, (req, res) => {
  if (!active || state !== 'online' || !active.bot) {
    return res.status(409).json({
      error: 'Connect the bot and wait until it is online.'
    });
  }

  let command = String(req.body?.command || '').trim();

  if (!command || command.length > 100) {
    return res.status(400).json({
      error: 'Enter a Minecraft command up to 100 characters.'
    });
  }

  // Block multiple commands, control characters and command injection.
  if (/[\r\n\u0000-\u001f\u007f]/.test(command) || command.includes(';')) {
    return res.status(400).json({
      error: 'Only one command per send is allowed.'
    });
  }

  // Accept either "sellall" or "/sellall" before checking the command name.
  command = command.replace(/^\/+/, '');

  // Never send player-to-player chat or teleport-request commands.
  if (isRestrictedPlayerCommand(command)) {
    return res.status(403).json({ error: 'Player messaging and teleport-request commands are disabled.' });
  }

  if (!/^[A-Za-z0-9_:-]+(?:\s+[A-Za-z0-9_:.+-]+)*$/.test(command)) {
    return res.status(400).json({
      error: 'Invalid command format. Use command names and arguments only.'
    });
  }

  // Prevent command spam.
  const now = Date.now();

  if (now - lastServerCommandAt < 1000) {
    return res.status(429).json({
      error: 'Please wait a second between server commands.'
    });
  }

  lastServerCommandAt = now;

  try {
    active.bot.chat('/' + command);

    addActivity('Dashboard server command sent: /' + command);

    res.json({
      ok: true,
      result: 'Sent to Minecraft: /' + command
    });

  } catch (err) {
    const message = err?.message || 'Could not send command.';
    addActivity('Server command error: ' + message);

    res.status(500).json({ error: message });
  }
});

app.post('/api/tpa', requireDashboard, (req, res) => {
  if (!active || state !== 'online' || !active.bot) return res.status(409).json({ error: 'Connect the bot first.' });
  const action = String(req.body?.action || '').toLowerCase();
  const allowed = { tpa: `/tpa ${config.owner}`, tpahere: `/tpahere ${config.owner}`, cancel: '/tpacancel' };
  if (!Object.hasOwn(allowed, action)) return res.status(400).json({ error: 'Only owner-directed TPA, TPahere and cancel are available.' });
  try { active.bot.chat(allowed[action]); addActivity(`Owner-only teleport action: ${action} (target ${config.owner}).`); res.json({ ok: true, result: `Sent ${action} request command${action === 'cancel' ? '' : ' to ' + config.owner}.` }); }
  catch (err) { res.status(500).json({ error: err.message || 'Could not send teleport command.' }); }
});

app.post('/api/survival/settings', requireDashboard, (req, res) => {
  const survival = active?.getRuntime?.()?.survival;
  if (!survival) return res.status(409).json({ error: 'Connect the bot first.' });
  const settings = survival.setOptions({ autoEat: req.body?.autoEat, autoArmor: req.body?.autoArmor });
  addActivity(`Survival settings updated: auto-eat ${settings.autoEat ? 'on' : 'off'}, auto-armor ${settings.autoArmor ? 'on' : 'off'}.`);
  res.json({ ok: true, settings });
});

let uploadedSchematicName = null;
app.post('/api/schematic/upload', requireDashboard, express.raw({ type: 'application/octet-stream', limit: '5mb' }), async (req, res) => {
  if (!active || state !== 'online') return res.status(409).json({ error: 'Connect the bot first.' });
  try {
    const runtime = active.getRuntime();
    if (!runtime?.builder) return res.status(409).json({ error: 'Builder is still loading.' });
    const filename = decodeURIComponent(String(req.get('X-File-Name') || 'build.schem')).replace(/[\\/]/g, '_');
    const summary = await runtime.builder.load(req.body, filename);
    uploadedSchematicName = filename;
    addActivity(`Schematic loaded: ${filename} (${summary.total} blocks).`);
    res.json({ ok: true, summary });
  } catch (err) { res.status(400).json({ error: err.message || 'Could not read schematic.' }); }
});

app.post('/api/schematic/build', requireDashboard, async (req, res) => {
  if (!active || state !== 'online') return res.status(409).json({ error: 'Connect the bot first.' });
  try {
    const builder = active.getRuntime()?.builder;
    if (!builder) return res.status(409).json({ error: 'Builder is still loading.' });
    addActivity(`Build requested${uploadedSchematicName ? `: ${uploadedSchematicName}` : ''}.`);
    builder.start({ anchor: req.body?.anchor, materialChests: req.body?.materialChests, toolsChests: req.body?.toolsChests, temporaryChests: req.body?.temporaryChests, temporaryBlock: req.body?.temporaryBlock, clearArea: req.body?.clearArea !== false, delayMs: req.body?.delayMs })
      .then(result => addActivity(result.message))
      .catch(err => addActivity(`Build error: ${err.message}`));
    res.json({ ok: true, result: 'Build job started. Watch Activity for progress and errors.' });
  } catch (err) { addActivity(`Build error: ${err.message}`); res.status(400).json({ error: err.message || 'Build failed.' }); }
});

app.get('/api/schematic/status', requireDashboard, (_req, res) => {
  const builder = active?.getRuntime?.()?.builder;
  res.json({ summary: builder?.summary?.() || null, progress: builder?.getProgress?.() || null });
});

app.post('/api/schematic/stop', requireDashboard, (_req, res) => {
  const builder = active?.getRuntime?.()?.builder;
  const stopped = builder?.stop?.() || false;
  res.json({ ok: true, result: stopped ? 'Build stop requested.' : 'No build is currently running.' });
});

app.post('/api/task', requireDashboard, async (req, res) => {
  if (!active || state !== 'online') {
    return res.status(409).json({
      error: 'Connect the bot and wait until it is online.'
    });
  }

  const task = String(req.body?.task || '').trim();

  if (!task || task.length > 240) {
    return res.status(400).json({
      error: 'Enter a task up to 240 characters.'
    });
  }

  try {
    const runtime = active.getRuntime();

    if (!runtime || !runtime.navigation || !runtime.mining) {
      return res.status(409).json({
        error: 'Bot is still loading its world. Try again in a moment.'
      });
    }

    const planner = createTaskPlanner({
      bot: active.bot,
      getRuntime: active.getRuntime,
      ownerName: config.owner,
      report: addActivity
    });

    addActivity(`Dashboard task: ${task}`);

    const result = await planner.run(task);

    addActivity(`Task result: ${result}`);

    res.json({ ok: true, result });

  } catch (err) {
    const message = err?.message || 'Task failed.';

    addActivity(`Task error: ${message}`);

    res.status(400).json({ error: message });
  }
});

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

const server = app.listen(PORT, () => {
  console.log(`Minecraft AI Companion dashboard listening on port ${PORT}`);
});

// WebSocket upgrades for the live viewer use the same public port.
server.on('upgrade', (req, socket, head) => {
  const url = typeof req.url === 'string' ? req.url : '';
  if (url === '/live' || url.startsWith('/live/') || url.startsWith('/live?')) {
    liveProxy.handleUpgrade(req, socket, head);
    return;
  }
  socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  socket.destroy();
});

function shutdown() {
  stopBot();
  try { liveProxy.close(); } catch { /* ignore */ }

  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

process.on('unhandledRejection', (err) => {
  console.error(
    'Unhandled promise rejection:',
    err?.message || err
  );
});
