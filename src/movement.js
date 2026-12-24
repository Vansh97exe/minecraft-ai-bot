// src/movement.js
// Direct player controls: walk, jump, sprint, stop.
//
// These are short manual actions. Long walks use src/navigation.js.
// Every control has an end time, so the bot never walks forever by mistake.

'use strict';

const CONTROLS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];
const MAX_SECONDS = 10;
const JUMP_HOLD_MS = 350;

function createMovement({ bot, logger }) {
  const timers = new Map();
  let sprinting = false;

  const clearTimer = (name) => {
    const t = timers.get(name);
    if (t) clearTimeout(t);
    timers.delete(name);
  };

  const release = (name) => {
    clearTimer(name);
    try { bot.setControlState(name, false); } catch { /* bot may be gone */ }
  };

  // Hold a direction for a number of seconds, then release it.
  function walk(direction, seconds) {
    if (!CONTROLS.includes(direction) || direction === 'jump' || direction === 'sneak') {
      return { ok: false, error: `Unknown direction: ${direction}` };
    }
    const secs = Math.min(Math.max(Number(seconds) || 2, 0.2), MAX_SECONDS);
    clearTimer(direction);
    bot.setControlState(direction, true);
    // Pathfinder clears all control states when it stops, sprint included.
    // Put sprint back, so "!sprint" stays on for the next walk.
    if (sprinting) {
      try { bot.setControlState('sprint', true); } catch { /* ignore */ }
    }
    timers.set(direction, setTimeout(() => {
      timers.delete(direction);
      try { bot.setControlState(direction, false); } catch { /* ignore */ }
      logger.debug(`${direction} ended after ${secs}s`);
    }, Math.round(secs * 1000)));
    return { ok: true, seconds: secs };
  }

  // One short jump.
  function jump() {
    clearTimer('jump');
    bot.setControlState('jump', true);
    timers.set('jump', setTimeout(() => {
      timers.delete('jump');
      try { bot.setControlState('jump', false); } catch { /* ignore */ }
    }, JUMP_HOLD_MS));
    return { ok: true };
  }

  function setSprint(on) {
    sprinting = !!on;
    bot.setControlState('sprint', sprinting);
    return sprinting;
  }

  function toggleSprint() {
    return setSprint(!sprinting);
  }

  // Stop walking and jumping at once. Sprint stays as it is when keepSprint is true,
  // so "!sprint" then "!forward" works as you expect. "!stop" clears sprint too.
  function stopAll(keepSprint = false) {
    for (const name of CONTROLS) {
      if (name === 'sprint' && keepSprint) continue;
      clearTimer(name);
      try { bot.setControlState(name, false); } catch { /* ignore */ }
    }
    if (!keepSprint) sprinting = false;
  }

  function active() {
    return {
      directions: CONTROLS.filter((n) => timers.has(n)),
      sprinting,
    };
  }

  const isSprinting = () => sprinting;

  return { walk, jump, setSprint, toggleSprint, stopAll, active, isSprinting, release, MAX_SECONDS };
}

module.exports = { createMovement, CONTROLS };
