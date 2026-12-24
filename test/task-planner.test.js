'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTaskPlanner } = require('../src/task-planner');

function fixture() {
  const calls = [];
  const bot = {
    entity: { position: { floored: () => ({ x: 1, y: 64, z: 2 }) } },
    health: 20, food: 18,
    players: { Vanshisdeadly: { entity: { position: { floored: () => ({ x: 2, y: 64, z: 2 }) } } } },
    registry: { blocksByName: { stone: { id: 1 }, oak_log: { id: 2 } }, itemsByName: {} },
  };
  const runtime = {
    movement: { stopAll: () => calls.push('movement-stop') },
    navigation: { stop: () => calls.push('navigation-stop'), follow: () => calls.push('follow'), goTo: async () => ({ ok: true }) },
    mining: { stop: () => calls.push('mining-stop'), mine: async () => ({ ok: true, message: 'mined' }), mineArea: async () => ({ ok: true, message: 'area mined' }) },
    inventory: { summary: () => 'inventory summary' },
  };
  const planner = createTaskPlanner({ bot, getRuntime: () => runtime, ownerName: 'Vanshisdeadly', report: () => {} });
  return { planner, calls };
}

test('stop cancels movement and tasks', async () => {
  const { planner, calls } = fixture();
  assert.match(await planner.run('stop'), /Stopped/);
  assert.deepEqual(calls, ['mining-stop', 'navigation-stop', 'movement-stop']);
});
test('inventory and status intents return useful data', async () => {
  const { planner } = fixture();
  assert.equal(await planner.run('inventory'), 'inventory summary');
  assert.match(await planner.run('status'), /Health 20\/20/);
});
test('follow intent targets the configured owner only', async () => {
  const { planner, calls } = fixture();
  assert.match(await planner.run('follow me'), /Following Vanshisdeadly/);
  assert.deepEqual(calls, ['follow']);
});
test('unsupported or ambiguous tasks are rejected', async () => {
  const { planner } = fixture();
  await assert.rejects(planner.run('do something cool'), /did not understand/);
});
test('teleport-request commands are rejected', async () => {
  const { planner } = fixture();
  await assert.rejects(planner.run('tpahere Vanshisdeadly'), /Teleport requests/);
  await assert.rejects(planner.run('tpaccept'), /Teleport requests/);
});
