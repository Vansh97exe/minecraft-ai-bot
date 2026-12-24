// src/navigation.js
// Safe walking to a place, following a player, and walking up to a block.
// Uses mineflayer-pathfinder for the route search.
//
// Safety choices for a public server:
//   - No digging (canDig = false). The bot does not break player builds.
//   - No towers and no parkour jumps.
//   - Small drop limit (maxDropDown), so the bot will not jump off cliffs.
//   - No drop into liquid of any height (infiniteLiquidDropdownDistance = false).
//     The default is true, and that lets the bot drop into lava. We turn it off.
//   - Lava, fire, magma, cactus and berry bushes are avoided blocks.
//   - Liquid has a high cost, so the route goes around it when it can.
//   - The bot never walks while it stands in lava or fire.
//   - A watchdog stops the bot when it makes no progress (stuck).
//   - Every failure is reported to the owner in clear words.

'use strict';

const { Movements, goals } = require('mineflayer-pathfinder');

const AVOID_BLOCKS = [
  'lava', 'fire', 'soul_fire', 'magma_block', 'campfire', 'soul_campfire',
  'sweet_berry_bush', 'cactus', 'powder_snow', 'wither_rose',
];

function describePos(p) {
  if (!p) return 'unknown';
  return `x=${Math.floor(p.x)} y=${Math.floor(p.y)} z=${Math.floor(p.z)}`;
}

function buildMovements(bot, config) {
  const m = new Movements(bot);
  m.canDig = false;
  m.allow1by1towers = false;
  m.allowParkour = false;
  m.allowFreeMotion = false;
  m.allowSprinting = true;
  m.canOpenDoors = false;
  m.dontCreateFlow = true;
  m.dontMineUnderFallingBlock = true;
  m.maxDropDown = config.navMaxDropDown;
  m.infiniteLiquidDropdownDistance = false;
  m.liquidCost = 100;
  m.entityCost = 3;
  m.scafoldingBlocks = [];
  for (const name of AVOID_BLOCKS) {
    const block = bot.registry.blocksByName[name];
    if (block) m.blocksToAvoid.add(block.id);
  }
  return m;
}

function createNavigation({ bot, config, movement, logger, report }) {
  let movements = null;
  let active = null; // { type, label, goal, startedAt }
  let watchdog = null;
  let lastNoPathReport = 0;

  const send = (text) => {
    try {
      report(text);
    } catch (err) {
      logger.error(`Navigation report failed: ${err && err.message ? err.message : err}`);
    }
  };

  function ensureMovements() {
    if (!movements) movements = buildMovements(bot, config);
    bot.pathfinder.setMovements(movements);
  }

  function dangerBlock() {
    if (!bot.entity) return null;
    const p = bot.entity.position;
    for (const dy of [0, 1]) {
      const block = bot.blockAt(p.offset(0, dy, 0));
      if (!block) continue;
      if (/lava|fire/.test(block.name)) return block.name;
    }
    return null;
  }

  function clearWatchdog() {
    if (watchdog) clearInterval(watchdog);
    watchdog = null;
  }

  function stopInternal() {
    clearWatchdog();
    try { bot.pathfinder.setGoal(null); } catch { /* ignore */ }
    try { bot.pathfinder.stop(); } catch { /* ignore */ }
    // Keep the manual sprint setting. Pathfinder and manual walking both set
    // their own controls; "!stop" clears sprint in the command itself.
    if (movement) movement.stopAll(true);
    active = null;
  }

  // Stop all movement now. With a reason, tell the owner why.
  function stop(reason) {
    const was = active;
    stopInternal();
    if (reason) send(reason);
    return { stopped: !!was, was };
  }

  function startWatchdog() {
    clearWatchdog();
    let lastPos = bot.entity ? bot.entity.position.clone() : null;
    let lastProgress = Date.now();
    watchdog = setInterval(() => {
      if (!active || !bot.entity) return;

      const danger = dangerBlock();
      if (danger) {
        const label = active.label;
        stopInternal();
        logger.warn(`Danger block under bot: ${danger}. Stopped.`);
        send(`Danger: I stood in ${danger.replace('_', ' ')}. I stopped at ${describePos(bot.entity.position)}. The route was: ${label}.`);
        return;
      }

      if (active.type === 'follow') {
        const target = active.entity;
        if (!target || target.isValid === false || !target.position) {
          stopInternal();
          send(`${active.label} is gone. I stopped following.`);
        }
        return;
      }

      // goto / block walk: check that the bot is still making progress.
      const pos = bot.entity.position;
      if (lastPos && pos.distanceTo(lastPos) > 0.75) {
        lastPos = pos.clone();
        lastProgress = Date.now();
        return;
      }
      if (Date.now() - lastProgress > config.navStuckMs) {
        const label = active.label;
        stopInternal();
        logger.warn(`Navigation stuck for ${config.navStuckMs} ms. Stopped.`);
        send(`I cannot reach ${label}: I was stuck at ${describePos(pos)} for ${Math.round(config.navStuckMs / 1000)} seconds. I stopped.`);
      }
    }, 1000);
    if (watchdog.unref) watchdog.unref();
  }

  // Walk with any pathfinder goal. Resolves to { ok, message }.
  function walkGoal(goal, label, timeoutMs) {
    return new Promise((resolve) => {
      if (!bot.entity) {
        resolve({ ok: false, message: 'I am not in the world yet.' });
        return;
      }
      if (!bot.pathfinder) {
        resolve({ ok: false, message: 'Pathfinder is not loaded.' });
        return;
      }

      stopInternal();
      ensureMovements();
      active = { type: 'goto', label, startedAt: Date.now() };

      // Also stop if the bot dies or the connection drops.
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        bot.removeListener('death', onDeath);
        if (active && active.type === 'goto') stopInternal();
        resolve(result);
      };
      const onDeath = () => finish({ ok: false, message: `I cannot reach ${label}: I died on the way.` });
      bot.once('death', onDeath);

      const timer = setTimeout(() => {
        const where = bot.entity ? describePos(bot.entity.position) : 'unknown';
        finish({ ok: false, message: `I cannot reach ${label}: it took longer than ${Math.round(timeoutMs / 1000)} seconds. I stopped at ${where}.` });
      }, timeoutMs);

      startWatchdog();

      bot.pathfinder.goto(goal).then(() => {
        const pos = describePos(bot.entity.position);
        logger.info(`Reached ${label} at ${pos}.`);
        finish({ ok: true, message: `I reached ${label}. Now at ${pos}.` });
      }).catch((err) => {
        const name = err && err.name ? err.name : 'Error';
        const where = bot.entity ? describePos(bot.entity.position) : 'unknown';
        logger.warn(`Navigation to ${label} failed: ${name} ${err && err.message ? err.message : ''}`);
        if (name === 'NoPath' || name === 'Timeout') {
          finish({ ok: false, message: `I cannot reach ${label}: no safe path was found. It may be blocked, too far, or too dangerous (lava or a big drop). I stopped at ${where}.` });
        } else if (name === 'GoalChanged' || name === 'PathStopped') {
          finish({ ok: false, message: `I stopped before I reached ${label}. I am at ${where}.` });
        } else {
          finish({ ok: false, message: `I cannot reach ${label} because of an error (${name}). I am at ${where}.` });
        }
      });
    });
  }

  // Walk to a block position. Resolves to { ok, message }.
  function goTo(position, options = {}) {
    const label = options.label || `x=${position.x} y=${position.y} z=${position.z}`;
    const goal = new goals.GoalNear(position.x, position.y, position.z, options.range ?? 1);
    return walkGoal(goal, label, options.timeoutMs || config.navTimeoutMs);
  }

  // Walk into reach of a block, so the bot can dig it.
  // GoalLookAtBlock needs the world, not the bot: it looks along a ray
  // from the bot to the block. Passing the bot here crashes the path search.
  function approachBlock(block, options = {}) {
    const label = options.label || `the ${String(block.name).replace(/_/g, ' ')}`;
    const goal = new goals.GoalLookAtBlock(block.position, bot.world);
    return walkGoal(goal, label, options.timeoutMs || config.navTimeoutMs);
  }

  // Follow a player and keep a distance. Reports when the target is lost.
  function follow(entity, distance) {
    if (!bot.entity) return { ok: false, message: 'I am not in the world yet.' };
    if (!entity || !entity.position) return { ok: false, message: 'I cannot see you right now. Move closer, then try again.' };

    stopInternal();
    ensureMovements();
    const name = entity.username || entity.name || 'you';
    active = { type: 'follow', label: name, entity, startedAt: Date.now() };
    startWatchdog();
    bot.pathfinder.setGoal(new goals.GoalFollow(entity, distance), true);
    logger.info(`Following ${name} at distance ${distance}.`);
    return { ok: true, message: `I am following ${name} and will stay about ${distance} blocks away. Send !stop to end it.` };
  }

  // The path search failed while following. Say it, but not more than once in 15 s.
  function onPathUpdate(result) {
    if (!active || !result) return;
    if (result.status !== 'noPath' && result.status !== 'timeout') return;
    if (active.type === 'follow') {
      const now = Date.now();
      if (now - lastNoPathReport < 15000) return;
      lastNoPathReport = now;
      logger.warn(`Follow path failed: ${result.status}`);
      send(`I cannot find a safe path to ${active.label} right now (${result.status === 'timeout' ? 'search timed out' : 'no path'}). I will keep trying. Send !stop to end follow.`);
    }
  }

  function status() {
    if (!active) return null;
    return { type: active.type, label: active.label, since: active.startedAt };
  }

  return { goTo, approachBlock, follow, stop, status, onPathUpdate, isBusy: () => !!active, buildMovements: () => ensureMovements() };
}

module.exports = { createNavigation, buildMovements, describePos, AVOID_BLOCKS };
