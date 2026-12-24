// src/mining.js
// Find and mine blocks, use the right tool, collect the drops, stop when full.
//
// Safety rules:
//   - A fixed list of blocks is never mined: bedrock, portals, containers,
//     command blocks and other server or player things.
//   - Only blocks the bot can see in its own world are mined.
//   - A job has a time limit and a block limit. "!stop" ends it at once.
//   - The job stops when the inventory is full.
//   - Every result goes to the owner in clear words.

'use strict';

// Never mine these blocks. They are server or player things, or unbreakable.
const BLOCK_DENY = new Set([
  'bedrock', 'barrier', 'light', 'structure_void',
  'command_block', 'chain_command_block', 'repeating_command_block',
  'structure_block', 'jigsaw', 'end_portal', 'end_portal_frame', 'end_gateway',
  'nether_portal', 'spawner', 'chest', 'trapped_chest', 'barrel',
  'ender_chest', 'shulker_box', 'white_shulker_box',
  'water', 'lava', 'fire', 'soul_fire', 'reinforced_deepslate',
]);

const MAX_CONSECUTIVE_FAILURES = 5;
const PICKUP_ROUNDS = 4;
const ITEM_PICKUP_RADIUS = 6;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Run a promise with a time limit. onTimeout runs first, for cleanup.
function withTimeout(promise, ms, onTimeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        if (onTimeout) onTimeout();
      } catch { /* ignore */ }
      reject(new Error('timeout'));
    }, ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

function createMining({ bot, config, navigation, inventory, logger, report }) {
  let job = null; // { cancelled, startedAt }

  const send = (text) => {
    try {
      report(text);
    } catch (err) {
      logger.error(`Mining report failed: ${err && err.message ? err.message : err}`);
    }
  };

  const labelOf = (name) => String(name).replace(/_/g, ' ');

  function blockDefinition(name) {
    return bot.registry && bot.registry.blocksByName ? bot.registry.blocksByName[name] : null;
  }

  // Drops that lie near a place, from the bot's own view of the world.
  function droppedItemsNear(position) {
    return Object.values(bot.entities).filter((entity) => (
      entity
      && entity.name === 'item'
      && entity.position
      && entity.position.distanceTo(position) <= ITEM_PICKUP_RADIUS
    ));
  }

  // Drops are picked up when the bot stands close. Walk to them if they stay.
  async function collectDrops(position, currentJob) {
    for (let round = 0; round < PICKUP_ROUNDS; round += 1) {
      if (currentJob.cancelled) return;
      await sleep(350);
      const items = droppedItemsNear(position);
      if (!items.length) return;
      // Walk to the nearest drop. A failed walk is not a job failure;
      // the bot may still get the item on its next step.
      items.sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
      const target = items[0];
      await navigation.goTo(target.position.floored(), {
        label: 'a dropped item',
        range: 1,
        timeoutMs: 6000,
      });
      await sleep(250);
    }
  }

  // Is the block still the one we picked?
  function stillSame(block, name) {
    const now = bot.blockAt(block.position);
    return !!now && now.name === name;
  }

  // Is a position inside a box? A box has min and max corners.
  function inBox(pos, box) {
    if (!box) return true;
    return pos.x >= box.min.x && pos.x <= box.max.x
      && pos.y >= box.min.y && pos.y <= box.max.y
      && pos.z >= box.min.z && pos.z <= box.max.z;
  }

  // Blocks of one type near the bot, and inside the box when there is one.
  function findTargets(name, box) {
    const def = blockDefinition(name);
    if (!def) return [];
    return bot.findBlocks({
      matching: def.id,
      maxDistance: config.mineRadius,
      count: 64,
    }).filter((pos) => {
      const block = bot.blockAt(pos);
      return block && block.name === name && inBox(pos, box);
    });
  }

  // Mine one block, then pick up its drops. Resolves to { ok, reason }.
  async function mineOne(name, currentJob, box) {
    const positions = findTargets(name, box);

    if (!positions.length) return { ok: false, reason: 'no-blocks' };

    // Nearest first.
    positions.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
    const block = bot.blockAt(positions[0]);
    if (!block) return { ok: false, reason: 'gone' };

    if (inventory.needsMissingTool(block)) {
      const needed = Object.keys(block.harvestTools || {})
        .map((id) => bot.registry.items[id])
        .filter(Boolean)
        .map((item) => item.name.replace(/_/g, ' '));
      logger.warn(`No tool for ${name}. Needs one of: ${needed.join(', ')}`);
      return { ok: false, reason: 'no-tool', needed };
    }

    // Walk into reach, unless the bot is already there.
    if (!bot.canDigBlock(block)) {
      const walked = await navigation.approachBlock(block, {
        label: `the ${labelOf(name)}`,
        timeoutMs: Math.min(config.mineWalkTimeoutMs, config.mineTimeoutMs),
      });
      if (currentJob.cancelled) return { ok: false, reason: 'cancelled' };
      if (!walked.ok) return { ok: false, reason: 'unreachable', message: walked.message };
    }

    if (currentJob.cancelled) return { ok: false, reason: 'cancelled' };
    if (!stillSame(block, name)) return { ok: false, reason: 'gone' };
    if (!bot.canDigBlock(block)) return { ok: false, reason: 'unreachable' };

    await inventory.equipToolFor(block);

    let digTime = 3000;
    try {
      digTime = Math.max(1000, Number(bot.digTime(block)) || 3000);
    } catch { /* keep the fallback */ }
    const waitMs = Math.min(digTime + 5000, 30000);

    try {
      await withTimeout(bot.dig(block), waitMs, () => {
        try { bot.stopDigging(); } catch { /* ignore */ }
      });
    } catch (err) {
      logger.warn(`Dig failed for ${name}: ${err && err.message ? err.message : err}`);
      return { ok: false, reason: 'dig-failed' };
    }

    logger.info(`Mined ${name} at ${block.position.x},${block.position.y},${block.position.z}.`);
    await collectDrops(block.position, currentJob);
    return { ok: true };
  }

  function stop(reason) {
    if (!job) return false;
    job.cancelled = true;
    try { bot.stopDigging(); } catch { /* ignore */ }
    navigation.stop();
    logger.info('Mining job stopped.');
    if (reason) send(reason);
    return true;
  }

  // Mine up to `count` blocks with the given name.
  // scope is null for a search around the bot.
  // scope is { radius, box } for a job that only takes blocks in an area.
  // Resolves to { ok, message }. The message is also sent to the owner.
  async function runJob(blockName, count, scope = null) {
    if (job) {
      const message = 'I am already mining. Send !stop first.';
      send(message);
      return { ok: false, message };
    }

    const name = String(blockName || '').toLowerCase();
    const def = blockDefinition(name);
    if (!def) {
      const message = `I do not know the block "${name}". Use the Minecraft block name, for example oak_log.`;
      send(message);
      return { ok: false, message };
    }
    if (BLOCK_DENY.has(name) || name.endsWith('_shulker_box')) {
      const message = `I will not mine ${labelOf(name)}.`;
      send(message);
      return { ok: false, message };
    }
    if (!bot.entity) {
      const message = 'I am not in the world yet.';
      send(message);
      return { ok: false, message };
    }

    const wanted = Number.isInteger(count) ? count : 1;
    if (wanted < 1 || wanted > config.mineMaxCount) {
      const message = `I can mine 1 to ${config.mineMaxCount} blocks at a time.`;
      send(message);
      return { ok: false, message };
    }
    if (inventory.isFull()) {
      const message = 'My inventory is full. I did not mine anything.';
      send(message);
      return { ok: false, message };
    }

    const box = scope ? scope.box : null;
    job = { cancelled: false, startedAt: Date.now() };
    const currentJob = job;
    const before = inventory.snapshot();
    let mined = 0;
    let reason = 'done';
    let needed = [];
    let walkMessage = '';
    let failures = 0;

    try {
      for (let i = 0; i < wanted; i += 1) {
        if (currentJob.cancelled) { reason = 'cancelled'; break; }
        if (Date.now() - currentJob.startedAt > config.mineTimeoutMs) { reason = 'timeout'; break; }
        if (inventory.isFull()) { reason = 'full'; break; }

        const result = await mineOne(name, currentJob, box);
        if (result.ok) {
          mined += 1;
          failures = 0;
          continue;
        }
        if (result.reason === 'cancelled') { reason = 'cancelled'; break; }
        if (result.reason === 'no-blocks') { reason = 'no-blocks'; break; }
        if (result.reason === 'no-tool') { reason = 'no-tool'; needed = result.needed || []; break; }
        if (result.reason === 'unreachable') {
          failures += 1;
          walkMessage = result.message || '';
          if (failures >= MAX_CONSECUTIVE_FAILURES) { reason = 'unreachable'; break; }
          continue;
        }
        // "gone" and "dig-failed": try the next block.
        failures += 1;
        if (failures >= MAX_CONSECUTIVE_FAILURES) { reason = 'failed'; break; }
      }
    } finally {
      if (job === currentJob) job = null;
    }

    const gained = inventory.diff(before, inventory.snapshot());
    const gainedText = gained.length
      ? gained.slice(0, 5).map((g) => `${g.count} ${g.name}`).join(', ')
      : 'no new items';
    const free = inventory.slotsFree();
    const secs = Math.round((Date.now() - currentJob.startedAt) / 1000);

    const where = scope ? ` in a ${scope.radius} block area` : '';
    const parts = [`Mined ${mined} of ${wanted} ${labelOf(name)}${where} in ${secs}s.`, `Collected: ${gainedText}.`];

    if (reason === 'full') parts.push('I stopped because my inventory is full.');
    else if (reason === 'no-blocks') parts.push(scope
      ? `I found no more ${labelOf(name)} in that area.`
      : `I found no more ${labelOf(name)} within ${config.mineRadius} blocks.`);
    else if (reason === 'timeout') parts.push('I stopped because the job took too long.');
    else if (reason === 'cancelled') parts.push('I stopped on your order.');
    else if (reason === 'no-tool') {
      parts.push(needed.length
        ? `I need the right tool: ${needed.slice(0, 3).join(', ')}.`
        : 'I do not have the right tool for this block.');
    } else if (reason === 'unreachable') parts.push(walkMessage || 'I could not reach the next block.');
    else if (reason === 'failed') parts.push('I could not break the next block.');
    parts.push(`${free} of 36 slots are free.`);

    const message = parts.join(' ');
    send(message);
    logger.info(`Mining job ended (${reason}). Mined ${mined}, ${free} slots free.`);
    return { ok: mined > 0, message };
  }

  // Mine blocks of one type near the bot, wherever they are in reach.
  function mine(blockName, count) {
    return runJob(blockName, count, null);
  }

  // Mine blocks of one type inside a square area around the bot.
  // The area is fixed when the job starts. The bot does not follow the owner.
  async function mineArea(blockName, radius, count) {
    const r = Number(radius);
    if (!Number.isInteger(r) || r < 1 || r > config.mineAreaMaxRadius) {
      const message = `The area radius must be a whole number from 1 to ${config.mineAreaMaxRadius} blocks.`;
      send(message);
      return { ok: false, message };
    }
    if (!bot.entity) {
      const message = 'I am not in the world yet.';
      send(message);
      return { ok: false, message };
    }
    const c = bot.entity.position.floored();
    const box = {
      min: { x: c.x - r, y: c.y - r, z: c.z - r },
      max: { x: c.x + r, y: c.y + r, z: c.z + r },
    };
    logger.info(`Area job around x=${c.x} y=${c.y} z=${c.z}, radius ${r}.`);
    return runJob(blockName, count, { radius: r, box });
  }

  return { mine, mineArea, stop, isBusy: () => !!job, BLOCK_DENY };
}

module.exports = { createMining, BLOCK_DENY };
