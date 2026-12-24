'use strict';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const ARMOR_SLOTS = ['head', 'torso', 'legs', 'feet'];
const ARMOR_NAMES = {
  helmet: 'head', turtle_helmet: 'head', chestplate: 'torso', leggings: 'legs', boots: 'feet'
};
const TIER = { leather: 1, golden: 2, chainmail: 3, iron: 4, diamond: 5, netherite: 6, turtle: 2 };
const BAD_FOOD = /rotten_flesh|poisonous_potato|spider_eye|pufferfish|raw_chicken|suspicious_stew/;

function createSurvival({ bot, logger, report, autoEat = true, autoArmor = true }) {
  let timer = null;
  let busy = false;
  let lastEatAt = 0;
  const status = { autoEat, autoArmor, lastAction: 'Waiting for spawn', lastError: null };
  const say = (message) => { try { report(message); } catch {} };

  function armorScore(item) {
    const match = item.name.match(/^(leather|golden|chainmail|iron|diamond|netherite|turtle)_(helmet|chestplate|leggings|boots)$/);
    if (!match) return -1;
    const tier = TIER[match[1]] || 0;
    const used = Number(item.durabilityUsed) || 0;
    const durability = item.maxDurability ? Math.max(0, 1 - used / item.maxDurability) : 1;
    return tier * 100 + durability * 10;
  }

  async function equipBestArmor() {
    for (const slot of ARMOR_SLOTS) {
      const candidates = bot.inventory.items().filter(item => {
        const match = item.name.match(/^(?:leather|golden|chainmail|iron|diamond|netherite|turtle)_(helmet|chestplate|leggings|boots)$/);
        return match && ARMOR_NAMES[match[1]] === slot && (!item.maxDurability || item.durabilityUsed < item.maxDurability - 2);
      }).sort((a, b) => armorScore(b) - armorScore(a));
      if (!candidates.length) continue;
      const current = bot.inventory.slots[({ head: 5, torso: 6, legs: 7, feet: 8 })[slot]];
      if (current && armorScore(current) >= armorScore(candidates[0])) continue;
      await bot.equip(candidates[0], slot);
      status.lastAction = `Equipped ${candidates[0].name}`;
      logger.info(status.lastAction);
    }
  }

  async function eatIfNeeded() {
    if (!autoEat || typeof bot.food !== 'number' || bot.food > 14 || Date.now() - lastEatAt < 8000) return;
    const foods = bot.inventory.items().filter(item => bot.registry.foodsByName[item.name] && !BAD_FOOD.test(item.name));
    foods.sort((a, b) => (bot.registry.foodsByName[b.name].foodPoints || 0) - (bot.registry.foodsByName[a.name].foodPoints || 0));
    if (!foods.length) {
      status.lastAction = 'Hungry: no safe food in inventory';
      return;
    }
    await bot.equip(foods[0], 'hand');
    await bot.consume();
    lastEatAt = Date.now();
    status.lastAction = `Ate ${foods[0].name}`;
    say(`Survival: I ate ${foods[0].name} because hunger was low.`);
  }

  async function tick() {
    if (busy || !bot.entity || bot.health <= 0) return;
    busy = true;
    try {
      await eatIfNeeded();
      if (autoArmor) await equipBestArmor();
      status.lastError = null;
    } catch (err) {
      status.lastError = err.message || 'Survival automation failed';
      logger.warn(`Survival automation: ${status.lastError}`);
    } finally { busy = false; }
  }

  function start() {
    if (timer) return;
    timer = setInterval(tick, 5000);
    if (timer.unref) timer.unref();
    tick();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  function setOptions(options = {}) {
    if (typeof options.autoEat === 'boolean') status.autoEat = autoEat = options.autoEat;
    if (typeof options.autoArmor === 'boolean') status.autoArmor = autoArmor = options.autoArmor;
    return getStatus();
  }
  function getStatus() { return { ...status, health: bot.health ?? null, food: bot.food ?? null }; }
  return { start, stop, tick, setOptions, getStatus };
}

module.exports = { createSurvival };
