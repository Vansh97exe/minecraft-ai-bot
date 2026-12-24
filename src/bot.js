// src/bot.js
// Creates the Mineflayer bot, connects, and wires the command system in.
// Stage 2: owner-only chat commands.

'use strict';

const mineflayer = require('mineflayer');
const { pathfinder } = require('mineflayer-pathfinder');
const { OwnerAuth } = require('./owner-auth');
const { createCommands } = require('./commands');
const { createChatSender } = require('./chat-sender');
const { createMovement } = require('./movement');
const { createNavigation } = require('./navigation');
const { createInventory } = require('./inventory');
const { createMining } = require('./mining');
const { createBuilder } = require('./builder');
const { createSurvival } = require('./survival');
const { extractTeleportRequester } = require('./tpa-policy');

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };

function createLogger(level) {
  const min = LEVELS[level] ?? LEVELS.info;
  const stamp = () => new Date().toISOString();
  const make = (name, fn) => (msg, ...rest) => {
    if (LEVELS[name] >= min) fn(`[${stamp()}] [${name.toUpperCase()}] ${msg}`, ...rest);
  };
  const logger = {
    debug: make('debug', console.debug),
    info: make('info', console.log),
    warn: make('warn', console.warn),
    error: make('error', console.error),
  };
  // Used by commands.js to log chat only when the level allows it.
  logger.debugEnabled = LEVELS.debug >= min;
  return logger;
}

// Collect the readable text from a Minecraft chat component. The server can
// send a plain string, a JSON component or an NBT tree, so walk it all.
function chatText(value, out = [], depth = 0) {
  if (value === null || value === undefined || depth > 30) return out;
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) chatText(item, out, depth + 1);
    return out;
  }
  if (typeof value !== 'object') return out;
  // Chat component form: { text, translate, extra, with }.
  if (typeof value.text === 'string') out.push(value.text);
  if (typeof value.translate === 'string') out.push(value.translate);
  // NBT leaf form: { type: 'string', value: 'text' }.
  if (typeof value.value === 'string' && (value.type === 'string' || !value.text)) out.push(value.value);
  // Walk every child. This also covers the NBT form { type, value }.
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (child && typeof child === 'object') chatText(child, out, depth + 1);
  }
  return out;
}

function readableKickText(reason) {
  let text = reason;
  if (text && typeof text === 'object' && 'reason' in text) text = text.reason;
  if (typeof text === 'string') {
    // Some servers send the reason as a JSON string.
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') text = parsed;
    } catch { /* keep the plain string */ }
  }
  const COLOR_WORDS = new Set(['black', 'dark_blue', 'dark_green', 'dark_aqua', 'dark_red', 'dark_purple', 'gold', 'gray', 'dark_gray', 'blue', 'green', 'aqua', 'red', 'light_purple', 'yellow', 'white', 'bold', 'italic', 'underlined', 'strikethrough', 'obfuscated', 'reset']);
  const parts = chatText(text)
    .map((s) => String(s).replace(/\u00a7[0-9a-fk-orx]/gi, '').trim())
    .filter((s) => s && !COLOR_WORDS.has(s.toLowerCase()) && s !== 'compound' && s !== 'list' && s !== 'string');
  // Remove duplicates and join the lines.
  const joined = [...new Set(parts)].join(' ').replace(/\s+/g, ' ').trim();
  return joined || String(reason);
}

// Turn Mineflayer/Minecraft error strings into useful hints.
function explainError(err) {
  const text = String(err && err.message ? err.message : err);
  const hints = [
    [/ECONNREFUSED|connect ECONNREFUSED/i, 'The server refused the connection. Check MC_HOST and MC_PORT, and check that the server is online.'],
    [/ENOTFOUND|getaddrinfo/i, 'The host name could not be found. Check MC_HOST for typos.'],
    [/ETIMEDOUT|timed out|timeout/i, 'The connection timed out. Check your internet and the server address.'],
    [/unsupported protocol version|unknown version/i, 'Mineflayer does not know MC_VERSION. Use 1.21.4.'],
    [/Outdated client|Outdated server|Incompatible client/i, 'The server does not accept this Minecraft version. MC_VERSION must match the server.'],
    [/Failed to verify username|Invalid session|online-mode/i, 'The server is in online mode (premium). MC_AUTH=offline cannot join it.'],
    [/You are not allowed|not allowed to join|blacklisted|banned/i, 'The server blocked this bot. Do not retry in a loop. Ask the server staff first.'],
    [/Server is full/i, 'The server is full. Try again later.'],
    [/bot verification|verify you are human|Sonar/i, 'The server has bot protection. A Mineflayer bot usually cannot pass it. Ask the server staff, or use another server.'],
    [/unusual activity|too many accounts|VPN|anonymi[sz]ing|looks like it comes from/i, 'The server protection blocked this IP address. Cloud and VPN addresses are often blocked. Ask the server staff to allow your IP, or run the bot from a home connection.'],
    [/throttled|too many connection|slow down/i, 'The server blocks fast reconnects. Wait 1 to 2 minutes before you restart the bot.'],
    [/protocol|version/i, 'The server runs a Minecraft version that Mineflayer does not know. MC_VERSION must be a version Mineflayer supports.'],
  ];
  for (const [pattern, hint] of hints) {
    if (pattern.test(text)) return hint;
  }
  return null;
}

function createBot(config, { logger = createLogger(config.logLevel) } = {}) {
  logger.info(`Connecting to ${config.host}:${config.port} as "${config.username}" (version ${config.version}, auth ${config.auth})...`);

  const bot = mineflayer.createBot({
    host: config.host,
    port: config.port,
    username: config.username,
    version: config.version,
    auth: config.auth,
    hideErrors: false,
  });

  const auth = new OwnerAuth({
    ownerUsername: config.owner,
    secret: config.ownerSecret,
    codeLength: config.authCodeLength,
    ttlMs: config.authTtlMs,
    maxAttempts: config.authMaxAttempts,
    sessionIdleMs: config.sessionIdleMs,
    logger,
  });

  // All outgoing chat goes through a slow queue, so the bot is not kicked for spamming.
  const sender = createChatSender(bot, {
    intervalMs: config.chatSendIntervalMs,
    logger,
  });

  // Pathfinder must be loaded before a goal is set. It loads right away;
  // the bot only uses it after spawn.
  bot.loadPlugin(pathfinder);

  // movement, navigation and commands are made at spawn, when the world
  // and the block list are ready.
  let movement = null;
  let navigation = null;
  let inventory = null;
  let mining = null;
  let builder = null;
  let survival = null;
  let commands = null;

  let connected = false;
  let connectTimer = null;
  let shuttingDown = false;
  let sweepTimer = null;
  const num = (v) => (typeof v === 'number' ? v : 'unknown');

  const clearConnectTimer = () => {
    if (connectTimer) clearTimeout(connectTimer);
    connectTimer = null;
  };

  // If nothing happens within the timeout, close the socket so we do not hang forever.
  connectTimer = setTimeout(() => {
    if (!connected) {
      logger.error(`No spawn after ${config.connectTimeoutMs} ms. Closing the connection.`);
      try { bot.quit('connect timeout'); } catch { /* ignore */ }
    }
  }, config.connectTimeoutMs);

  bot.on('login', () => {
    logger.info('Login accepted. Waiting for the world to load...');
  });

  // AuthMeReloaded support for offline-mode servers. Only react to explicit
  // registration/login prompts. Never print or log the password.
  let authMeActionSent = false;
  // TPA policy: only Vanshisdeadly may request a teleport to this bot.
  // If the server announces a request from the owner, accept that request;
  // all other requesters are never accepted. Bot-originated requests are
  // issued only by the authenticated owner's !tpa / !tpahere commands.
  const handledTpaMessages = new Map();
  bot.on('messagestr', (message, position) => {
    const line = String(message || '').replace(/\u00a7[0-9a-fk-or]/gi, '').trim();
    // Only parse server/system chat for TPA notices; never auto-accept from a
    // normal player chat line that could imitate a plugin announcement.
    const requester = position === 0 ? null : extractTeleportRequester(line);
    if (requester) {
      const now = Date.now();
      if (now - (handledTpaMessages.get(requester.toLowerCase()) || 0) > 5000) {
        handledTpaMessages.set(requester.toLowerCase(), now);
        if (requester.toLowerCase() === String(config.owner).toLowerCase()) {
          logger.info(`Owner TPA request detected from ${requester}; accepting.`);
          try { bot.chat(`/tpaccept ${config.owner}`); } catch (err) { logger.warn(`Could not accept owner TPA: ${err.message}`); }
        } else {
          logger.warn(`Ignored TPA request from non-owner ${requester}.`);
          // Do not issue an unqualified /tpdeny: on some plugins that can deny
          // a different player's queued request. The non-owner is never accepted.
        }
      }
    }

    if (!config.authmePassword || authMeActionSent) return;
    const text = String(message || '');
    let action = null;
    try {
      if (new RegExp(config.authmeRegisterRegex, 'i').test(text)) action = 'register';
      else if (new RegExp(config.authmeLoginRegex, 'i').test(text)) action = 'login';
    } catch (err) {
      logger.error('Invalid AUTHME_REGISTER_REGEX or AUTHME_LOGIN_REGEX setting.');
      return;
    }
    if (!action) return;
    authMeActionSent = true;
    const command = action === 'register'
      ? `/register ${config.authmePassword} ${config.authmePassword}`
      : `/login ${config.authmePassword}`;
    logger.info(`AuthMe ${action} prompt detected; submitting authentication command.`);
    try { bot.chat(command); }
    catch (err) { logger.error(`AuthMe command could not be sent: ${err.message}`); }
  });

  bot.once('spawn', () => {
    connected = true;
    clearConnectTimer();
    const p = bot.entity.position;
    logger.info(`Spawned in world "${bot.game.dimension}" as ${bot.username}.`);
    logger.info(`Position: x=${p.x.toFixed(1)} y=${p.y.toFixed(1)} z=${p.z.toFixed(1)}`);

    movement = createMovement({ bot, logger });
    navigation = createNavigation({
      bot,
      config,
      movement,
      logger,
      // Results of walks and follows go to the owner in private.
      report: (text) => sender.whisper(config.owner, text),
    });
    inventory = createInventory({ bot, logger });
    mining = createMining({
      bot, config, navigation, inventory, logger,
      report: (text) => sender.whisper(config.owner, text),
    });
    builder = createBuilder({ bot, navigation, inventory, logger, report: (text) => sender.whisper(config.owner, text) });
    survival = createSurvival({ bot, logger, report: (text) => sender.whisper(config.owner, text), autoEat: config.autoEat, autoArmor: config.autoArmor });
    survival.start();
    commands = createCommands({ bot, config, auth, sender, movement, navigation, mining, inventory, builder, logger });
    commands.attach();

    logger.info(`Owner commands are on. Owner name: ${config.owner}. Private commands need !auth first.`);

    // Drop expired challenges so memory stays small on a phone.
    sweepTimer = setInterval(() => auth.sweep(), 60000);
    if (sweepTimer.unref) sweepTimer.unref();
  });

  // Health and food come from the server a moment after spawn.
  let firstHealthLog = true;
  bot.on('health', () => {
    if (firstHealthLog && connected) {
      firstHealthLog = false;
      logger.info(`Survival data received. Health: ${num(bot.health)}/20, food: ${num(bot.food)}/20.`);
    }
  });

  // A session must end when its player leaves: on an offline-mode server
  // another person can join later with the same name.
  bot.on('playerLeft', (player) => {
    try {
      auth.onPlayerLeave(player.username);
    } catch (err) {
      logger.error(`Session cleanup failed: ${err && err.message ? err.message : err}`);
    }
  });

  bot.on('end', (reason) => {
    clearConnectTimer();
    if (sweepTimer) clearInterval(sweepTimer);
    if (mining) mining.stop();
    if (builder) builder.stop();
    if (survival) survival.stop();
    if (navigation) navigation.stop();
    if (movement) movement.stopAll();
    sender.stop();
    logger.warn(`Connection closed: ${reason}`);
    // A bare socket close hides the cause. Name the usual ones.
    if (/socketClosed|ECONNRESET|socket hang up/i.test(String(reason))) {
      logger.warn('Hint: the server closed the socket without a message. Common causes: MC_VERSION does not match the server, the server runs a Minecraft version Mineflayer does not support, or the server has bot protection or online mode.');
    }
  });

  bot.on('kicked', (reason) => {
    const text = readableKickText(reason);
    logger.error(`Kicked by server: ${text}`);
    const hint = explainError(text);
    if (hint) logger.error(`Hint: ${hint}`);
  });

  bot.on('error', (err) => {
    logger.error(`Error: ${err && err.message ? err.message : err}`);
    const hint = explainError(err);
    if (hint) logger.error(`Hint: ${hint}`);
  });

  // The path search reports through this event. On a public server a follow
  // can fail when you jump over a wall or into a cave.
  bot.on('path_update', (result) => {
    if (navigation) navigation.onPathUpdate(result);
  });

  bot.on('death', () => {
    logger.warn('The bot died.');
    if (mining) mining.stop();
    if (builder) builder.stop();
    if (survival) survival.stop();
    if (navigation) navigation.stop();
    if (movement) movement.stopAll();
  });

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}. Disconnecting...`);
    clearConnectTimer();
    if (sweepTimer) clearInterval(sweepTimer);
    if (mining) mining.stop();
    if (builder) builder.stop();
    if (survival) survival.stop();
    if (navigation) navigation.stop();
    if (movement) movement.stopAll();
    sender.stop();
    try { bot.quit('shutdown'); } catch { /* ignore */ }
  };

  return { bot, auth, sender, getRuntime: () => ({ movement, navigation, inventory, mining, builder, survival, commands, sender }), shutdown, logger };
}

module.exports = { createBot, createLogger, explainError, readableKickText };
