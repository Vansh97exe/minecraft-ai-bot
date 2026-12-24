'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCommands } = require('../src/commands');

test('ignores every non-owner chat and whisper without replying', () => {
  const sent = [];
  const bot = { username: 'VanshHelper', players: {} };
  const auth = {
    enabled: true,
    isOwnerName: name => String(name).toLowerCase() === 'vanshisdeadly',
    isAuthenticated: () => false,
    createChallenge: () => ({ ok: true, challenge: 'abc', expiresAt: Date.now() + 10000 }),
    verify: () => ({ ok: false }),
    onPlayerLeave: () => {},
    logout: () => {},
    getSessionInfo: () => null,
  };
  const sender = { whisper: (to, message) => sent.push({ to, message }), chat: message => sent.push({ to: 'PUBLIC', message }) };
  const noop = () => {};
  const commands = createCommands({
    bot, config: { owner: 'Vanshisdeadly', followDistance: 3, mineMaxCount: 64, mineAreaMaxRadius: 16 },
    auth, sender, movement: { stopAll: noop }, navigation: { stop: noop }, mining: { stop: noop },
    inventory: { summary: () => 'inventory' }, builder: null,
    logger: { info: noop, warn: noop, error: noop, debug: noop, debugEnabled: false },
  });
  commands.handle('RandomPlayer', '!help', 'chat');
  commands.handle('RandomPlayer', 'hello', 'whisper');
  commands.handle('RandomPlayer', '!auth', 'chat');
  assert.deepEqual(sent, []);
});

test('owner responses are private, never public chat', () => {
  const sent = [];
  const bot = { username: 'VanshHelper', players: {} };
  const auth = {
    enabled: true,
    isOwnerName: name => String(name).toLowerCase() === 'vanshisdeadly',
    isAuthenticated: () => true,
    createChallenge: () => ({ ok: true, challenge: 'abc', expiresAt: Date.now() + 10000 }),
    verify: () => ({ ok: true }),
    onPlayerLeave: () => {}, logout: () => {}, getSessionInfo: () => null,
  };
  const sender = { whisper: (to, message) => sent.push({ to, message }), chat: message => sent.push({ to: 'PUBLIC', message }) };
  const noop = () => {};
  const commands = createCommands({
    bot, config: { owner: 'Vanshisdeadly', followDistance: 3, mineMaxCount: 64, mineAreaMaxRadius: 16 },
    auth, sender, movement: { stopAll: noop }, navigation: { stop: noop }, mining: { stop: noop },
    inventory: { summary: () => 'inventory' }, builder: null,
    logger: { info: noop, warn: noop, error: noop, debug: noop, debugEnabled: false },
  });
  commands.handle('Vanshisdeadly', '!ping', 'chat');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'Vanshisdeadly');
});
