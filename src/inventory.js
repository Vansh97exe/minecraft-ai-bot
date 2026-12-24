// src/inventory.js
// Small helpers for the bot's own inventory.
//
//   - Read what the bot carries, and how many slots are free.
//   - Pick the right tool for a block, and keep tools that are almost broken.
//
// The game data (item names, block data) comes from mineflayer's registry,
// so the names always match Minecraft 1.21.4.

'use strict';

// A tool is an item whose name ends like this. A sword can cut some plants,
// and shears cut leaves and wool.
const TOOL_NAME_PATTERN = /_(pickaxe|axe|shovel|hoe|sword)$|^shears$/;

// Do not equip a tool with this many uses left or less.
const MIN_TOOL_USES = 5;

function createInventory({ bot, logger }) {
  // Minecraft name for an item stack, for example "oak_log".
  function nameOf(item) {
    const def = bot.registry.items[item.type];
    return def ? def.name : `item_${item.type}`;
  }

  // Every stack the bot carries, with a readable name.
  function stacks() {
    return bot.inventory.items().map((item) => ({ item, name: nameOf(item), count: item.count }));
  }

  function slotsFree() {
    try {
      return bot.inventory.emptySlotCount();
    } catch {
      return 0;
    }
  }

  function isFull() {
    return slotsFree() <= 0;
  }

  function countByName(name) {
    return bot.inventory.items()
      .filter((item) => nameOf(item) === name)
      .reduce((sum, item) => sum + item.count, 0);
  }

  // Map of name -> total count. Used to see what a mining job added.
  function snapshot() {
    const map = new Map();
    for (const stack of stacks()) {
      map.set(stack.name, (map.get(stack.name) || 0) + stack.count);
    }
    return map;
  }

  // Compare two snapshots. Returns [{ name, count }] of what is new.
  function diff(before, after) {
    const out = [];
    for (const [name, count] of after) {
      const added = count - (before.get(name) || 0);
      if (added > 0) out.push({ name, count: added });
    }
    return out.sort((a, b) => b.count - a.count);
  }

  // Tools the bot can use on this block, best first.
  // A block has harvestTools when a tool is needed to get a drop.
  function usableTools(block) {
    const required = block.harvestTools;
    const found = [];
    for (const item of bot.inventory.items()) {
      const name = nameOf(item);
      if (!TOOL_NAME_PATTERN.test(name)) continue;
      // A block that needs a tool only accepts the listed item types.
      if (required && !required[item.type]) continue;
      // Skip a tool that is about to break.
      if (item.maxDurability && item.durabilityUsed >= item.maxDurability - MIN_TOOL_USES) continue;
      let time = 1000;
      try {
        time = block.digTime(item.type);
      } catch { /* keep the fallback */ }
      found.push({ item, name, time });
    }
    found.sort((a, b) => a.time - b.time);
    return found;
  }

  // True when the block needs a tool the bot does not have.
  function needsMissingTool(block) {
    const required = block.harvestTools;
    if (!required) return false;
    return !bot.inventory.items().some((item) => required[item.type]);
  }

  // Put the best tool for the block in the bot's hand.
  // Resolves to { tool } (tool is null when the hand is enough).
  async function equipToolFor(block) {
    const best = usableTools(block)[0];
    if (!best) {
      // No good tool. Empty the hand, so a wrong tool does not slow us down.
      if (bot.heldItem) {
        try { await bot.unequip('hand'); } catch { /* ignore */ }
      }
      return { tool: null };
    }
    if (bot.heldItem && bot.heldItem.type === best.item.type) return { tool: best };
    try {
      await bot.equip(best.item, 'hand');
      logger.debug(`Equipped ${best.name}.`);
      return { tool: best };
    } catch (err) {
      logger.warn(`Could not equip ${best.name}: ${err && err.message ? err.message : err}`);
      return { tool: null };
    }
  }

  // Short text for the owner: "12 oak_log, 40 cobblestone; 3 of 36 slots free".
  function summary(maxItems = 6) {
    const list = stacks()
      .sort((a, b) => b.count - a.count)
      .slice(0, maxItems)
      .map((s) => `${s.count} ${s.name}`);
    const free = slotsFree();
    const head = list.length ? list.join(', ') : 'nothing';
    return `I carry ${head}. ${free} of 36 slots are free.`;
  }

  return {
    nameOf, stacks, slotsFree, isFull, countByName, snapshot, diff,
    usableTools, needsMissingTool, equipToolFor, summary,
  };
}

module.exports = { createInventory, TOOL_NAME_PATTERN, MIN_TOOL_USES };
