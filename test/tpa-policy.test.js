'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isTeleportCommand, isRestrictedPlayerCommand, extractTeleportRequester } = require('../src/tpa-policy');

test('blocks common TPA request, accept, deny, cancel and aliases', () => {
  for (const command of [
    '/tpa Someone', '/tpahere Someone', '/tpaccept', '/tpdeny', '/tpacancel',
    '/tpacceptall', '/tpdenyall', '/tpaall', '/tpask Someone', '/call Someone',
    '/essentials:tpa Someone', '/tpohere Someone', '/teleport Someone',
  ]) assert.equal(isTeleportCommand(command), true, command);
});

test('blocks TPA and player-message commands from generic dashboard endpoint', () => {
  for (const command of ['/msg Someone hello', '/tellraw @a hi', '/say hello', '/tpaccept Vanshisdeadly']) {
    assert.equal(isRestrictedPlayerCommand(command), true, command);
  }
  assert.equal(isRestrictedPlayerCommand('/sellall'), false);
});

test('extracts requester names from common TPA announcements', () => {
  assert.equal(extractTeleportRequester('Vanshisdeadly has requested to teleport to you.'), 'Vanshisdeadly');
  assert.equal(extractTeleportRequester('Vanshisdeadly wants you to teleport to them.'), 'Vanshisdeadly');
  assert.equal(extractTeleportRequester('Teleport request from Vanshisdeadly'), 'Vanshisdeadly');
  assert.equal(extractTeleportRequester('RandomPlayer has requested to teleport to you.'), 'RandomPlayer');
  assert.equal(extractTeleportRequester('hello everyone'), null);
});
