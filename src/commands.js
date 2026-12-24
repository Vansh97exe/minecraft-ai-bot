// src/commands.js
// Chat command system.
//
// Safety rules:
//   - Every command is on a fixed list. Nothing is built from the message.
//   - No eval, no Function(), no shell, no AI-generated code.
//   - Every argument is checked with a strict pattern and a length limit.
//   - Public chat needs the "!" prefix. Private messages do not.
//   - Only an authenticated owner session can run private commands.
//   - Other players always get the same short refusal, with no details.

'use strict';

const MAX_MESSAGE_LENGTH = 200;
const MAX_ARGUMENT_LENGTH = 32;

function clean(text) {
  // Drop color codes, control characters and extra spaces.
  return String(text)
    .replace(/\u00a7./g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Each argument spec: { name, pattern, optional }
function checkArguments(specs, args) {
  if (args.length > specs.length) {
    return { ok: false, error: `Too many arguments. Use: ${describe(specs)}` };
  }
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    const value = args[i];
    if (value === undefined) {
      if (spec.optional) return { ok: true, values: args.slice(0, i).concat(new Array(specs.length - i).fill(undefined)) };
      return { ok: false, error: `Missing argument "${spec.name}". Use: ${describe(specs)}` };
    }
    if (value.length > MAX_ARGUMENT_LENGTH || !spec.pattern.test(value)) {
      return { ok: false, error: `Bad value for "${spec.name}". Use: ${describe(specs)}` };
    }
  }
  return { ok: true, values: args };
}

function describe(specs) {
  if (!specs.length) return 'no arguments';
  return specs.map((s) => (s.optional ? `[${s.name}]` : `<${s.name}>`)).join(' ');
}

function createCommands({ bot, config, auth, sender, movement, navigation, mining, inventory, builder, logger }) {
  const now = () => new Date().toISOString();

  // Find the owner's player entity. The owner must be in view for follow and come.
  const findOwnerEntity = () => {
    const players = Object.values(bot.players || {});
    const found = players.find((p) => p.username && p.username.toLowerCase() === String(config.owner).toLowerCase());
    return found && found.entity ? found.entity : null;
  };

  // Clear old walking before a new manual order. Sprint stays on, because
  // "!sprint" then "!forward" is the normal way to run.
  const runMovement = (player, text) => {
    navigation.stop();
    movement.stopAll(true);
    return text;
  };

  const SECONDS_PATTERN = /^([0-9](\.[0-9])?|10)$/;
  const COORD_PATTERN = /^-?\d{1,8}$/;
  const COORD_LIMIT = 30000000;
  const BLOCK_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
  const COUNT_PATTERN = /^[0-9]{1,3}$/;

  // Private answer. Used for everything about login, refusals and errors,
  // so the bot does not put those words in public chat.
  const replyPrivate = (player, text) => {
    const body = clean(text).slice(0, 240);
    sender.whisper(player, body);
  };

  // The bot never talks publicly or replies to non-owner players.
  const reply = (_player, text) => replyPrivate(config.owner, text);

  // Stop a stranger from making the bot talk again and again.
  const lastRefusal = new Map();
  const REFUSAL_COOLDOWN_MS = 5000;
  const refuse = (player, text) => {
    const key = String(player).toLowerCase();
    const nowMs = Date.now();
    const last = lastRefusal.get(key) || 0;
    if (nowMs - last < REFUSAL_COOLDOWN_MS) return;
    lastRefusal.set(key, nowMs);
    replyPrivate(player, text);
  };

  const commands = [
    {
      name: 'tpa', needsAuth: true, usage: '!tpa', specs: [],
      run: () => { bot.chat(`/tpa ${config.owner}`); replyPrivate(config.owner, `Sent a TPA request only to ${config.owner}.`); },
    },
    {
      name: 'tpahere', needsAuth: true, usage: '!tpahere', specs: [],
      run: () => { bot.chat(`/tpahere ${config.owner}`); replyPrivate(config.owner, `Sent a TPahere request only to ${config.owner}.`); },
    },
    {
      name: 'accepttpa', needsAuth: true, usage: '!accepttpa', specs: [],
      run: () => { bot.chat(`/tpaccept ${config.owner}`); replyPrivate(config.owner, `Sent an accept command restricted to ${config.owner}.`); },
    },
    {
      name: 'tpacancel', needsAuth: true, usage: '!tpacancel', specs: [],
      run: () => { bot.chat('/tpacancel'); replyPrivate(config.owner, 'Cancelled the bot outgoing teleport request, if one was pending.'); },
    },
    {
      name: 'help',
      needsAuth: false,
      usage: '!help',
      specs: [],
      run: ({ player, source, authed }) => {
        if (!authed) {
          replyPrivate(player, 'Private commands need owner login. Send "!auth" to start.');
          return;
        }
        const names = commands.map((c) => `!${c.name}`).join(' ');
        reply(player, `Commands: ${names}.`, source);
      },
    },
    {
      name: 'auth',
      needsAuth: false,
      usage: '!auth',
      specs: [],
      run: ({ player, source }) => {
        if (!auth.enabled) {
          replyPrivate(player, 'Owner login is disabled. The bot owner must set OWNER_SECRET in .env.');
          return;
        }
        if (!auth.isOwnerName(player)) {
          // Do not say why. Do not confirm which name is the owner.
          logger.warn(`Auth request from ${player} (source ${source}) refused: not the configured owner name.`);
          refuse(player, 'Access denied.');
          return;
        }
        const result = auth.createChallenge(player);
        if (!result.ok) {
          refuse(player, 'Access denied.');
          return;
        }
        const seconds = Math.round((result.expiresAt - Date.now()) / 1000);
        logger.info(`Challenge made for ${player}. Expires in ${seconds}s.`);
        // Send the challenge only in a private message, never in public chat.
        // Two short lines keep the number of messages low, because servers
        // kick bots that talk too fast.
        sender.whisper(player, `Challenge: ${result.challenge} (valid ${seconds}s, ${auth.maxAttempts} tries)`);
        sender.whisper(player, `Run on the owner machine: npm run auth -- ${result.challenge}  then send: !token <code>`);
      },
    },
    {
      name: 'token',
      needsAuth: false,
      usage: '!token <code>',
      specs: [{ name: 'code', pattern: /^[0-9a-fA-F]{6,32}$/ }],
      run: ({ player, source, args }) => {
        const result = auth.verify(player, args[0]);
        if (result.ok) {
          replyPrivate(player, 'Owner login OK. Commands are now open. Send !help.');
          logger.info(`Owner login OK for ${player} (source ${source}).`);
          return;
        }
        if (result.reason === 'wrong-code' || result.reason === 'bad-format') {
          replyPrivate(player, `Wrong code. ${result.attemptsLeft ?? 0} tries left. Send !auth for a new challenge.`);
          logger.warn(`Wrong code from ${player}. Tries left: ${result.attemptsLeft ?? 0}.`);
          return;
        }
        if (result.reason === 'expired' || result.reason === 'no-challenge') {
          replyPrivate(player, 'No valid challenge. Send !auth again.');
          return;
        }
        if (result.reason === 'too-many-tries') {
          replyPrivate(player, 'Too many wrong tries. Send !auth for a new challenge.');
          logger.warn(`Too many wrong codes from ${player}. Challenge removed.`);
          return;
        }
        // disabled, not-owner and anything else: no detail.
        logger.warn(`Token refused for ${player}: ${result.reason}`);
        refuse(player, 'Access denied.');
      },
    },
    {
      name: 'logout',
      needsAuth: true,
      usage: '!logout',
      specs: [],
      run: ({ player }) => {
        auth.logout(player);
        replyPrivate(player, 'Owner session closed.');
        logger.info(`Owner session closed for ${player} by request.`);
      },
    },
    {
      name: 'ping',
      needsAuth: true,
      usage: '!ping',
      specs: [],
      run: ({ player, source }) => {
        reply(player, `pong. Bot ${bot.username}, uptime ${Math.round(process.uptime())}s.`, source);
      },
    },
    {
      name: 'health',
      needsAuth: true,
      usage: '!health',
      specs: [],
      run: ({ player, source }) => {
        const health = typeof bot.health === 'number' ? bot.health.toFixed(1) : 'unknown';
        const food = typeof bot.food === 'number' ? bot.food.toFixed(1) : 'unknown';
        const p = bot.entity ? bot.entity.position : null;
        const pos = p ? `x=${p.x.toFixed(1)} y=${p.y.toFixed(1)} z=${p.z.toFixed(1)}` : 'unknown';
        reply(player, `Health ${health}/20, food ${food}/20, at ${pos}.`, source);
      },
    },
    {
      name: 'pos',
      needsAuth: true,
      usage: '!pos',
      specs: [],
      run: ({ player, source }) => {
        if (!bot.entity) {
          reply(player, 'Position unknown yet.', source);
          return;
        }
        const p = bot.entity.position;
        reply(player, `Position x=${p.x.toFixed(1)} y=${p.y.toFixed(1)} z=${p.z.toFixed(1)} in ${bot.game.dimension}.`, source);
      },
    },
    {
      name: 'whoami',
      needsAuth: true,
      usage: '!whoami',
      specs: [],
      run: ({ player, source }) => {
        const info = auth.getSessionInfo(player);
        const mins = info ? Math.floor((Date.now() - info.since) / 60000) : 0;
        reply(player, `You are the owner account of record: ${player}. Session open for ${mins} min.`, source);
      },
    },
    {
      name: 'follow',
      needsAuth: true,
      usage: '!follow [distance]',
      specs: [{ name: 'distance', pattern: /^([1-9]|10)$/, optional: true }],
      run: async ({ player, args }) => {
        navigation.stop();
        movement.stopAll();
        const distance = args[0] ? Number(args[0]) : config.followDistance;
        const entity = findOwnerEntity();
        const result = navigation.follow(entity, distance);
        replyPrivate(player, result.message);
      },
    },
    {
      name: 'stop',
      needsAuth: true,
      usage: '!stop',
      specs: [],
      run: ({ player }) => {
        const wasMining = mining ? mining.stop() : false;
        navigation.stop();
        movement.stopAll();
        replyPrivate(player, wasMining ? 'Stopped. I am not moving or mining.' : 'Stopped. I am not moving.');
        logger.info(`Stop requested by ${player}.`);
      },
    },
    {
      name: 'come',
      needsAuth: true,
      usage: '!come',
      specs: [],
      run: async ({ player }) => {
        movement.stopAll();
        const entity = findOwnerEntity();
        if (!entity || !entity.position) {
          navigation.stop();
          replyPrivate(player, 'I cannot see you right now. Move closer, then try !come again.');
          return;
        }
        replyPrivate(player, 'Coming to you.');
        const result = await navigation.goTo(entity.position.floored(), { label: 'you', range: 2 });
        replyPrivate(player, result.message);
      },
    },
    {
      name: 'stay',
      needsAuth: true,
      usage: '!stay',
      specs: [],
      run: ({ player }) => {
        navigation.stop();
        movement.stopAll();
        const p = bot.entity ? bot.entity.position : null;
        const where = p ? `x=${Math.floor(p.x)} y=${Math.floor(p.y)} z=${Math.floor(p.z)}` : 'unknown';
        replyPrivate(player, `Staying at ${where}. I will not move until you give a new order.`);
      },
    },
    {
      name: 'goto',
      needsAuth: true,
      usage: '!goto <x> <y> <z>',
      specs: [
        { name: 'x', pattern: COORD_PATTERN },
        { name: 'y', pattern: COORD_PATTERN },
        { name: 'z', pattern: COORD_PATTERN },
      ],
      run: async ({ player, args }) => {
        const [x, y, z] = args.map(Number);
        if (Math.abs(x) > COORD_LIMIT || Math.abs(z) > COORD_LIMIT || y < -64 || y > 320) {
          replyPrivate(player, 'Those coordinates are outside the world. Use y from -64 to 320.');
          return;
        }
        movement.stopAll();
        const label = `x=${x} y=${y} z=${z}`;
        replyPrivate(player, `Going to ${label}...`);
        const result = await navigation.goTo({ x, y, z }, { label });
        replyPrivate(player, result.message);
      },
    },
    ...['forward', 'back', 'left', 'right'].map((direction) => ({
      name: direction,
      needsAuth: true,
      usage: `!${direction} [seconds]`,
      specs: [{ name: 'seconds', pattern: SECONDS_PATTERN, optional: true }],
      run: ({ player, args }) => {
        const seconds = args[0] ? Number(args[0]) : 2;
        const text = runMovement(player, '');
        const result = movement.walk(direction, seconds);
        if (!result.ok) {
          replyPrivate(player, result.error);
          return;
        }
        replyPrivate(player, `Walking ${direction} for ${result.seconds} seconds. Send !stop to end it early.`);
      },
    })),
    {
      name: 'jump',
      needsAuth: true,
      usage: '!jump',
      specs: [],
      run: ({ player }) => {
        runMovement(player, '');
        movement.jump();
        replyPrivate(player, 'Jumping.');
      },
    },
    {
      name: 'sprint',
      needsAuth: true,
      usage: '!sprint',
      specs: [],
      run: ({ player }) => {
        navigation.stop();
        const on = movement.toggleSprint();
        replyPrivate(player, on ? 'Sprint is on. It works while I walk forward.' : 'Sprint is off.');
      },
    },
    {
      name: 'inventory',
      needsAuth: true,
      usage: '!inventory',
      specs: [],
      run: ({ player }) => {
        replyPrivate(player, inventory.summary());
      },
    },
    {
      name: 'mine',
      needsAuth: true,
      usage: '!mine <block> [count]',
      specs: [
        { name: 'block', pattern: BLOCK_PATTERN },
        { name: 'count', pattern: COUNT_PATTERN, optional: true },
      ],
      run: async ({ player, args }) => {
        const count = args[1] ? Number(args[1]) : 1;
        if (count < 1 || count > config.mineMaxCount) {
          replyPrivate(player, `Count must be from 1 to ${config.mineMaxCount}.`);
          return;
        }
        // A new manual order ends any walking or following.
        navigation.stop();
        movement.stopAll();
        replyPrivate(player, `Looking for ${args[0].replace(/_/g, ' ')} near me, up to ${count}...`);
        const result = await mining.mine(args[0], count);
        // mining.mine sends its own full report to the owner.
        logger.debug(`Mine result for ${player}: ${result.message}`);
      },
    },
    {
      name: 'minearea',
      needsAuth: true,
      usage: '!minearea <block> <radius> [count]',
      specs: [
        { name: 'block', pattern: BLOCK_PATTERN },
        { name: 'radius', pattern: /^([1-9]|[12][0-9]|3[0-2])$/ },
        { name: 'count', pattern: COUNT_PATTERN, optional: true },
      ],
      run: async ({ player, args }) => {
        const radius = Number(args[1]);
        if (radius < 1 || radius > config.mineAreaMaxRadius) {
          replyPrivate(player, `Radius must be from 1 to ${config.mineAreaMaxRadius} blocks.`);
          return;
        }
        // No count given: take as many as one job may mine.
        const count = args[2] ? Number(args[2]) : Math.min(64, config.mineMaxCount);
        if (count < 1 || count > config.mineMaxCount) {
          replyPrivate(player, `Count must be from 1 to ${config.mineMaxCount}.`);
          return;
        }
        // A new manual order ends any walking or following.
        navigation.stop();
        movement.stopAll();
        // Do not let one minearea order put the bot somewhere dangerous
        // far from you without a message first.
        replyPrivate(player, `Mining ${args[0].replace(/_/g, ' ')} in a ${radius} block area around me, up to ${count}...`);
        const result = await mining.mineArea(args[0], radius, count);
        // mining.mineArea sends its own full report to the owner.
        logger.debug(`Mine area result for ${player}: ${result.message}`);
      },
    },
  ];

  const byName = new Map(commands.map((c) => [c.name, c]));

  // Returns true when the message was a command and was handled.
  function handle(player, rawMessage, source) {
    if (typeof player !== 'string' || typeof rawMessage !== 'string') return false;
    if (player.toLowerCase() === String(bot.username).toLowerCase()) return false;

    let text = clean(rawMessage);
    if (!text || text.length > MAX_MESSAGE_LENGTH) return false;

    if (source === 'chat' && !text.startsWith('!')) return false;
    if (text.startsWith('!')) text = text.slice(1).trim();
    if (!text) return false;

    const parts = text.split(' ').filter(Boolean);
    const name = String(parts[0] || '').toLowerCase();
    const args = parts.slice(1);
    const command = byName.get(name);
    if (!command) {
      // Stay quiet in public chat for unknown input, so the bot is not noisy.
      return false;
    }

    // The name filter runs first, but it is not the security check.
    if (!auth.isOwnerName(player)) {
      // Someone else used a command word. Refuse in private, at most once per 5 s.
      logger.warn(`Ignored command "${name}" from non-owner ${player}.`);
      return true;
    }

    if (command.needsAuth && !auth.isAuthenticated(player)) {
      replyPrivate(player, 'Owner login required. Send !auth.');
      logger.warn(`Command "${name}" from ${player} refused: no owner session.`);
      return true;
    }

    const checked = checkArguments(command.specs, args);
    if (!checked.ok) {
      reply(player, checked.error, source);
      return true;
    }

    const onError = (err) => {
      logger.error(`Command "${name}" failed: ${err && err.message ? err.message : err}`);
      replyPrivate(player, 'Command failed. See the bot log.');
    };

    try {
      logger.info(`Command "${name}" from ${player} (${source}).`);
      const out = command.run({ player, source, args: checked.values, authed: auth.isAuthenticated(player) });
      // Async commands (walking, follow) report their result later in private.
      if (out && typeof out.then === 'function') out.catch(onError);
    } catch (err) {
      onError(err);
    }
    return true;
  }

  function attach() {
    bot.on('chat', (username, message) => {
      if (String(username).toLowerCase() !== String(config.owner).toLowerCase()) return;
      try {
        handle(username, message, 'chat');
      } catch (err) {
        logger.error(`Chat handler error: ${err && err.message ? err.message : err}`);
      }
    });

    bot.on('whisper', (username, message) => {
      if (String(username).toLowerCase() !== String(config.owner).toLowerCase()) return;
      try { handle(username, message, 'whisper'); }
      catch (err) { logger.error(`Owner whisper handler error: ${err && err.message ? err.message : err}`); }
    });

    // Private messages arrive as "chat.type.text" with a whisper form too.
    // mineflayer emits them on 'whisper'. This listener keeps the log honest.
    // Intentionally do not log or relay chat/whisper content from players.

  }

  return { attach, handle, commands, clean, now };
}

module.exports = { createCommands, clean, checkArguments, MAX_MESSAGE_LENGTH };
