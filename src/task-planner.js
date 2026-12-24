'use strict';

// Deterministic natural-language task router. No external AI/API key is required.
// It deliberately supports a small, safe set of unambiguous commands.
function createTaskPlanner({ bot, getRuntime, ownerName, report }) {
  const clean = (value) => String(value || '').trim().replace(/\s+/g, ' ').slice(0, 240);
  const respond = (message) => { try { report(message); } catch { /* dashboard may be closing */ } };

  async function run(input) {
    const text = clean(input);
    const lower = text.toLowerCase();
    const runtime = getRuntime();
    if (!runtime || !bot.entity) throw new Error('Bot is not fully spawned yet.');
    if (/\b(tpa|tpahere|tpaccept|tpdeny|teleport request)\b/i.test(lower)) throw new Error('Teleport requests and player-to-player teleport commands are disabled for this bot.');

    if (/^(stop|stop moving|cancel|cancel task|halt)(\s+please)?[.! ]*$/.test(lower)) {
      runtime.mining.stop(); runtime.navigation.stop(); runtime.movement.stopAll();
      return 'Stopped movement and the active mining/navigation task.';
    }
    if (/^(inventory|show inventory|what are you carrying|check inventory)[.! ]*$/.test(lower)) {
      return runtime.inventory.summary();
    }
    if (/^(status|health|how are you|bot status)[.! ]*$/.test(lower)) {
      return `Health ${bot.health}/20, food ${bot.food}/20, position ${bot.entity.position.floored()}.`;
    }
    if (/^(follow( me)?|come with me|stay with me)[.! ]*$/.test(lower)) {
      const target = bot.players[ownerName] && bot.players[ownerName].entity;
      if (!target) throw new Error(`I cannot see ${ownerName}. Join the server first.`);
      runtime.navigation.follow(target, 2);
      return `Following ${ownerName}.`;
    }
    if (/^(come|come here|come to me|come to my position)[.! ]*$/.test(lower)) {
      const target = bot.players[ownerName] && bot.players[ownerName].entity;
      if (!target) throw new Error(`I cannot see ${ownerName}. Join the server first.`);
      const p = target.position.floored();
      const result = runtime.navigation.goTo(p, { label: `${ownerName}'s position`, range: 2 });
      return result && typeof result.then === 'function' ? (await result, `Reached ${ownerName}'s position.`) : `Moving to ${ownerName}.`;
    }
    const gotoMatch = lower.match(/^(?:go to|walk to|move to)\s+(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)[.! ]*$/);
    if (gotoMatch) {
      const pos = { x: Number(gotoMatch[1]), y: Number(gotoMatch[2]), z: Number(gotoMatch[3]) };
      if (Object.values(pos).some((n) => !Number.isFinite(n) || Math.abs(n) > 30000000)) throw new Error('Coordinates are outside the valid world range.');
      const result = await runtime.navigation.goTo(pos, { label: 'dashboard destination', range: 1 });
      if (!result || !result.ok) throw new Error((result && result.message) || 'Could not reach those coordinates safely.');
      return 'Reached the requested coordinates.';
    }
    const mineMatch = lower.match(/^(?:mine|collect|gather)\s+(?:(\d{1,2})\s+)?([a-z][a-z0-9 _-]{0,35}?)(?:\s+blocks?)?[.! ]*$/);
    if (mineMatch) {
      const count = mineMatch[1] ? Number(mineMatch[1]) : 8;
      const name = mineMatch[2].trim().replace(/[ -]+/g, '_');
      const blockName = bot.registry.blocksByName[name] ? name : Object.keys(bot.registry.blocksByName).find((n) => n.replace(/_/g, ' ') === mineMatch[2].trim());
      if (!blockName) throw new Error(`Unknown block “${mineMatch[2].trim()}”. Use the Minecraft block name, for example: mine 8 oak log.`);
      if (count < 1 || count > 32) throw new Error('Mining count must be between 1 and 32.');
      const result = await runtime.mining.mine(blockName, count);
      if (!result || !result.ok) throw new Error((result && result.message) || 'Mining task could not be completed.');
      return result.message || `Mining task finished for ${blockName}.`;
    }
    const eatMatch = lower.match(/^(?:eat|consume)(?:\s+food)?[.! ]*$/);
    if (eatMatch) {
      const foods = bot.inventory.items().filter((item) => bot.registry.foodsByName[item.name]);
      if (!foods.length) throw new Error('I do not have edible food in my inventory.');
      foods.sort((a, b) => (bot.registry.foodsByName[b.name].foodPoints || 0) - (bot.registry.foodsByName[a.name].foodPoints || 0));
      await bot.equip(foods[0], 'hand');
      await bot.consume();
      return `Ate ${foods[0].name}.`;
    }
    const craftMatch = lower.match(/^craft\s+(?:(\d{1,2})\s+)?([a-z][a-z0-9 _-]{0,35})[.! ]*$/);
    if (craftMatch) {
      const amount = craftMatch[1] ? Number(craftMatch[1]) : 1;
      const itemName = craftMatch[2].trim().replace(/[ -]+/g, '_');
      const item = bot.registry.itemsByName[itemName];
      if (!item) throw new Error(`Unknown item “${craftMatch[2]}”.`);
      if (amount < 1 || amount > 16) throw new Error('Craft amount must be between 1 and 16.');
      const recipes = bot.recipesFor(item.id, null, 1, null);
      if (!recipes.length) throw new Error(`I cannot craft ${itemName} with the materials currently available at this crafting location.`);
      const recipe = recipes[0];
      const table = recipe.requiresTable ? bot.findBlock({ matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 4 }) : null;
      if (recipe.requiresTable && !table) throw new Error('A crafting table is required nearby (within 4 blocks).');
      await bot.craft(recipe, amount, table || null);
      return `Crafted ${amount} × ${itemName}.`;
    }
    const equipMatch = lower.match(/^equip\s+([a-z][a-z0-9 _-]{0,35})[.! ]*$/);
    if (equipMatch) {
      const name = equipMatch[1].trim().replace(/[ -]+/g, '_');
      const item = bot.inventory.items().find((entry) => entry.name === name);
      if (!item) throw new Error(`I do not have ${name} in my inventory.`);
      await bot.equip(item, 'hand');
      return `Equipped ${name}.`;
    }
    const areaMatch = lower.match(/^mine area\s+([a-z][a-z0-9 _-]{0,35})\s+(?:radius\s+)?(\d{1,2})[.! ]*$/);
    if (areaMatch) {
      const name = areaMatch[1].trim().replace(/[ -]+/g, '_');
      if (!bot.registry.blocksByName[name]) throw new Error(`Unknown block “${areaMatch[1]}”.`);
      const radius = Number(areaMatch[2]);
      if (radius < 1 || radius > 8) throw new Error('Area radius must be between 1 and 8.');
      const result = await runtime.mining.mineArea(name, radius);
      if (!result || !result.ok) throw new Error((result && result.message) || 'Area mining could not be completed.');
      return result.message || `Area mining finished for ${name}.`;
    }
    throw new Error('I did not understand that task. Try: follow me, come here, stop, inventory, status, go to 10 64 -20, mine 8 oak log, mine area stone radius 3, craft 4 torch, eat, or equip iron pickaxe.');
  }

  return { run };
}

module.exports = { createTaskPlanner };
