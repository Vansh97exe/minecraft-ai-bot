// src/config.js
// Loads settings from .env and checks them before the bot starts.
// If a required value is missing or wrong, the bot stops with a clear message.

'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];
const SECRET_MIN_LENGTH = 32;

function required(name) {
  const value = (process.env[name] || '').trim();
  if (!value) {
    throw new Error(`Missing setting ${name}. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

function toInt(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = (process.env[name] || '').trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Setting ${name} must be a whole number from ${min} to ${max}. Got: "${raw}"`);
  }
  return value;
}

function loadConfig() {
  const logLevel = (process.env.LOG_LEVEL || 'info').trim().toLowerCase();
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new Error(`LOG_LEVEL must be one of: ${LOG_LEVELS.join(', ')}. Got: "${logLevel}"`);
  }

  const auth = (process.env.MC_AUTH || 'offline').trim().toLowerCase();
  if (auth !== 'offline' && auth !== 'microsoft') {
    throw new Error(`MC_AUTH must be "offline" or "microsoft". Got: "${auth}"`);
  }
  if (auth === 'microsoft') {
    throw new Error('MC_AUTH=microsoft is not supported yet. Use MC_AUTH=offline on an offline-mode server.');
  }

  // The owner secret is required. Without it nobody can log in, so stop here
  // instead of starting a bot that refuses every command.
  const ownerSecret = (process.env.OWNER_SECRET || '').trim();
  if (!ownerSecret) {
    throw new Error([
      'Missing setting OWNER_SECRET.',
      'Make one with:',
      '  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"',
      'Then put it in .env as OWNER_SECRET=<the value>. Keep it private.',
    ].join('\n'));
  }
  if (ownerSecret.length < SECRET_MIN_LENGTH) {
    throw new Error(`OWNER_SECRET must be at least ${SECRET_MIN_LENGTH} characters. Make a longer random value.`);
  }
  if (/[\s\u0000-\u001f\u007f]/.test(ownerSecret)) {
    throw new Error('OWNER_SECRET must not contain spaces or control characters.');
  }

  const config = {
    host: required('MC_HOST'),
    port: toInt('MC_PORT', 25565, { min: 1, max: 65535 }),
    version: (process.env.MC_VERSION || '1.21.4').trim(),
    username: required('BOT_USERNAME'),
    authmePassword: (process.env.AUTHME_PASSWORD || '').trim(),
    authmeRegisterRegex: (process.env.AUTHME_REGISTER_REGEX || '(register your account|please register|use \\/register)').trim(),
    authmeLoginRegex: (process.env.AUTHME_LOGIN_REGEX || '(please login|please log in|use \\/login|login required)').trim(),
    auth,
    owner: (process.env.OWNER_USERNAME || 'Vanshisdeadly').trim(),
    ownerSecret,
    authTtlMs: toInt('AUTH_TTL_MS', 120000, { min: 15000, max: 600000 }),
    authCodeLength: toInt('AUTH_CODE_LENGTH', 10, { min: 6, max: 32 }),
    authMaxAttempts: toInt('AUTH_MAX_ATTEMPTS', 3, { min: 1, max: 10 }),
    sessionIdleMs: toInt('SESSION_IDLE_MS', 1200000, { min: 60000 }),
    chatSendIntervalMs: toInt('CHAT_SEND_INTERVAL_MS', 500, { min: 250, max: 5000 }),
    followDistance: toInt('FOLLOW_DISTANCE', 3, { min: 1, max: 10 }),
    navTimeoutMs: toInt('NAV_TIMEOUT_MS', 60000, { min: 5000, max: 600000 }),
    navMaxDropDown: toInt('NAV_MAX_DROP_DOWN', 2, { min: 0, max: 4 }),
    navStuckMs: toInt('NAV_STUCK_MS', 10000, { min: 3000, max: 120000 }),
    mineRadius: toInt('MINE_RADIUS', 32, { min: 4, max: 64 }),
    mineMaxCount: toInt('MINE_MAX_COUNT', 64, { min: 1, max: 256 }),
    mineAreaMaxRadius: toInt('MINE_AREA_MAX_RADIUS', 16, { min: 1, max: 32 }),
    mineTimeoutMs: toInt('MINE_TIMEOUT_MS', 180000, { min: 15000, max: 900000 }),
    mineWalkTimeoutMs: toInt('MINE_WALK_TIMEOUT_MS', 20000, { min: 5000, max: 120000 }),
    connectTimeoutMs: toInt('CONNECT_TIMEOUT_MS', 30000),
    autoEat: (process.env.AUTO_EAT || 'true').trim().toLowerCase() !== 'false',
    autoArmor: (process.env.AUTO_ARMOR || 'true').trim().toLowerCase() !== 'false',
    logLevel,
  };

  if (config.username.length > 16) {
    throw new Error('BOT_USERNAME must be 16 characters or less (Minecraft limit).');
  }
  if (!/^[A-Za-z0-9_]{3,16}$/.test(config.username)) {
    throw new Error('BOT_USERNAME can only use letters, numbers and _ (3 to 16 characters).');
  }
  if (config.owner.toLowerCase() === config.username.toLowerCase()) {
    throw new Error('OWNER_USERNAME cannot be the same as BOT_USERNAME.');
  }

  return config;
}

module.exports = { loadConfig, LOG_LEVELS, SECRET_MIN_LENGTH };
