'use strict';

const { Schematic } = require('prismarine-schematic');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const AIR = new Set(['air', 'cave_air', 'void_air']);
const PROTECTED = /bedrock|barrier|command_block|structure_block|portal|spawner|chest|barrel|shulker_box|beacon|end_portal|nether_portal/;
const SUPPORT_DEPENDENT = /^(?:sand|red_sand|gravel|anvil|chipped_anvil|damaged_anvil|dragon_egg|.*concrete_powder|torch|redstone_torch|soul_torch|rail|powered_rail|detector_rail|activator_rail|redstone_wire|repeater|comparator|lever|.*button|ladder|vine|tripwire|tripwire_hook|carpet|.*_flower|.*_sapling|wheat|carrots|potatoes|beetroots|sugar_cane|cactus|bamboo|scaffolding|farmland|candle|sea_pickle)$/;

function createBuilder({ bot, navigation, inventory, logger, report }) {
  const Vec3 = bot.entity.position.constructor;
  let blueprint = null;
  let job = null;
  let preparing = false;
  let lastSummary = null;
  const say = message => { try { report(message); } catch {} };
  const asPos = value => {
    const p = new Vec3(Number(value?.x), Number(value?.y), Number(value?.z));
    if (![p.x, p.y, p.z].every(Number.isInteger) || p.y < -64 || p.y > 320 || Math.abs(p.x) > 30000000 || Math.abs(p.z) > 30000000) throw new Error('Every chest coordinate must be a valid whole-world x,y,z coordinate.');
    return p;
  };
  const isAir = b => !!b && AIR.has(b.name);
  const samePos = (a,b) => a.x===b.x && a.y===b.y && a.z===b.z;

  function blockName(block) {
    if (!block) return null;
    if (block.name) return block.name;
    return bot.registry.blocksByStateId?.[block.stateId]?.name || bot.registry.blocks?.[block.type]?.name || null;
  }

  async function load(buffer, filename = 'uploaded.schem') {
    if (!/\.(schem|schematic)$/i.test(filename)) throw new Error('Upload a .schem or .schematic file.');
    if (!Buffer.isBuffer(buffer) || buffer.length < 8 || buffer.length > 5 * 1024 * 1024) throw new Error('Schematic must be between 8 bytes and 5 MB.');
    const parsed = await Schematic.read(buffer, bot.version);
    const size = parsed.size;
    if (!size || size.x * size.y * size.z > 30000 || size.x * size.y * size.z < 1) throw new Error('Schematic volume must be between 1 and 30,000 blocks.');
    const blocks = [], materials = new Map(), unsupported = new Set();
    const origin = parsed.start();
    await parsed.forEach((block, pos) => {
      const local = pos.minus(origin), name = blockName(block);
      if (!name || AIR.has(name)) return;
      if (!bot.registry.blocksByName[name] || !bot.registry.itemsByName[name]) { unsupported.add(name); return; }
      let properties = null;
      try { properties = block.getProperties?.() || null; } catch {}
      blocks.push({ name, x: local.x, y: local.y, z: local.z, stateId: block.stateId ?? null, properties });
      materials.set(name, (materials.get(name) || 0) + 1);
    });
    if (unsupported.size) throw new Error(`Unsupported/non-placeable blocks: ${[...unsupported].slice(0,10).join(', ')}.`);
    if (!blocks.length) throw new Error('Schematic contains no supported non-air blocks.');
    blueprint = { filename: filename.slice(0,100), size, blocks, materials: [...materials].map(([name,count])=>({name,count})) };
    lastSummary = { filename: blueprint.filename, size, total: blocks.length, materials: blueprint.materials };
    return lastSummary;
  }

  function summary() { return lastSummary; }
  function itemCount(name) { return bot.inventory.items().filter(i=>i.name===name).reduce((n,i)=>n+i.count,0); }

  async function openChest(pos) {
    const route = await navigation.goTo(pos, { label: `chest ${pos}`, range: 3 });
    if (!route?.ok) throw new Error(route.message || `Cannot reach chest ${pos}.`);
    const block = bot.blockAt(pos);
    if (!block || !/chest|barrel/.test(block.name)) throw new Error(`No chest/barrel at ${pos}.`);
    return bot.openContainer(block);
  }

  async function countAcross(chests, name) {
    let total = 0;
    for (const pos of chests) {
      const c = await openChest(pos);
      try { for (const s of c.containerItems()) if (bot.registry.items[s.type]?.name === name) total += s.count; }
      finally { try { await c.close(); } catch {} }
    }
    return total;
  }

  async function withdrawFrom(chests, name, wanted) {
    const def = bot.registry.itemsByName[name];
    if (!def) throw new Error(`No item definition for ${name}.`);
    let left = wanted;
    for (const pos of chests) {
      if (left <= 0) break;
      if (inventory.slotsFree() <= 0 && itemCount(name) === 0) throw new Error('Bot inventory is full; free slots and restart.');
      const c = await openChest(pos);
      try {
        const stacks = c.containerItems().filter(s => s.type === def.id);
        for (const s of stacks) {
          const take = Math.min(left, s.count);
          if (take > 0) { await c.withdraw(def.id, null, take); left -= take; }
          if (left <= 0) break;
        }
      } finally { try { await c.close(); } catch {} }
    }
    if (left > 0) throw new Error(`Chest stock short by ${left} ${name}.`);
  }

  async function restock(name, chests, returnPos) {
    const already = itemCount(name);
    if (already > 0) return;
    await withdrawFrom(chests, name, Math.min(64, blueprint.materials.find(m=>m.name===name)?.count || 64));
    if (returnPos) {
      const back = await navigation.goTo(returnPos, { label: 'construction site', range: 3 });
      if (!back?.ok) throw new Error(back.message || 'Could not return to construction site.');
    }
  }

  async function prepareTools(toolChests) {
    if (!toolChests.length) throw new Error('Provide at least one tools/armour chest coordinate.');
    const wanted = ['netherite_pickaxe','diamond_pickaxe','iron_pickaxe','stone_pickaxe','golden_pickaxe','wooden_pickaxe',
      'netherite_axe','diamond_axe','iron_axe','stone_axe','golden_axe','wooden_axe','netherite_shovel','diamond_shovel','iron_shovel','stone_shovel','golden_shovel','wooden_shovel','netherite_sword','diamond_sword','iron_sword','stone_sword','golden_sword','wooden_sword','netherite_hoe','diamond_hoe','iron_hoe','stone_hoe','golden_hoe','wooden_hoe','shears',
      'netherite_helmet','diamond_helmet','iron_helmet','chainmail_helmet','golden_helmet','leather_helmet','netherite_chestplate','diamond_chestplate','iron_chestplate','chainmail_chestplate','golden_chestplate','leather_chestplate',
      'netherite_leggings','diamond_leggings','iron_leggings','chainmail_leggings','golden_leggings','leather_leggings','netherite_boots','diamond_boots','iron_boots','chainmail_boots','golden_boots','leather_boots'];
    // Withdraw a small useful kit only; do not fill the whole inventory with duplicate tools.
    const groups = [wanted.filter(n=>n.endsWith('_pickaxe')), wanted.filter(n=>n.endsWith('_axe')), wanted.filter(n=>n.endsWith('_shovel')),
      wanted.filter(n=>n.endsWith('_sword')), wanted.filter(n=>n.endsWith('_hoe')), ['shears'],
      wanted.filter(n=>n.endsWith('_helmet')), wanted.filter(n=>n.endsWith('_chestplate')), wanted.filter(n=>n.endsWith('_leggings')), wanted.filter(n=>n.endsWith('_boots'))];
    for (const group of groups) {
      const carried = group.findIndex(name => itemCount(name) > 0);
      for (let index = 0; index < group.length; index++) {
        const name = group[index];
        const count = await countAcross(toolChests, name);
        if (count > 0) {
          // The list is ordered best-to-worst; replace carried gear only if the chest has better.
          if (carried === -1 || index < carried) await withdrawFrom(toolChests, name, 1);
          break;
        }
      }
    }
    if (!bot.inventory.items().some(item => /_pickaxe$/.test(item.name))) {
      throw new Error('The tools/armour chests do not contain a usable pickaxe. Add at least one pickaxe and restart the build.');
    }
    // Wear the best armour that is now in the bot's inventory.
    const slots = ['head','torso','legs','feet'];
    const suffix = ['helmet','chestplate','leggings','boots'];
    const tier = ['leather','golden','chainmail','iron','diamond','netherite'];
    for (let i=0;i<slots.length;i++) {
      const candidates = bot.inventory.items().filter(it => suffix[i] && it.name.endsWith('_'+suffix[i]));
      candidates.sort((a,b)=>tier.indexOf(b.name.split('_')[0])-tier.indexOf(a.name.split('_')[0]));
      if (candidates[0]) try { await bot.equip(candidates[0], slots[i]); } catch {}
    }
  }

  async function clearFootprint(anchor, current) {
    say('Clearing the complete schematic bounding box before construction…');
    const expected = new Map(blueprint.blocks.map(e=>[`${e.x},${e.y},${e.z}`,e.name]));
    for (let y=0;y<blueprint.size.y;y++) {
      for (let z=0;z<blueprint.size.z;z++) {
        for (let x=0;x<blueprint.size.x;x++) {
          if (current.cancelled) throw new Error('Build cancelled while clearing.');
          const p = new Vec3(anchor.x+x,anchor.y+y,anchor.z+z);
          const block = bot.blockAt(p);
          if (!block) throw new Error(`Cannot inspect ${p}: its chunk is not loaded. Move closer/load the area and retry.`);
          const wanted = expected.get(`${x},${y},${z}`);
          if (isAir(block) || (wanted && block.name===wanted)) continue;
          if (PROTECTED.test(block.name)) throw new Error(`Area clear stopped at protected block ${block.name} (${p}).`);
          if (block.diggable === false) throw new Error(`Cannot clear unbreakable block ${block.name} at ${p}.`);
          const route = await navigation.approachBlock(block,{label:`clear ${block.name}`});
          if (!route?.ok) throw new Error(route.message || `Cannot reach obstruction at ${p}.`);
          await inventory.equipToolFor(block);
          await bot.dig(block,'ignore');
          await sleep(150);
          current.cleared++;
        }
      }
    }
    say(`Area clear complete: ${current.cleared} obstruction(s) removed from the full schematic volume.`);
  }

  async function ensureTemporarySupport(target, tempChests, tempName, current) {
    const below = target.offset(0,-1,0);
    const existing = bot.blockAt(below);
    if (existing && existing.boundingBox === 'block') return;
    const def = bot.registry.itemsByName[tempName];
    if (!def) throw new Error(`Temporary block ${tempName} is not a placeable item.`);
    const column = [];
    let y = below.y;
    while (y > Math.max(-64, below.y - 64)) {
      const p = new Vec3(target.x,y,target.z);
      const b = bot.blockAt(p);
      if (b && b.boundingBox === 'block') break;
      column.push(p); y--;
    }
    const ground = bot.blockAt(new Vec3(target.x,y,target.z));
    if (!ground || ground.boundingBox !== 'block') throw new Error(`No solid anchor within 64 blocks below ${target}; temporary blocks cannot be placed safely in open void. Place one starter platform/anchor block first.`);
    for (let i=column.length-1;i>=0;i--) {
      if (current.cancelled) throw new Error('Build cancelled while placing temporary supports.');
      const p = column[i];
      let stack = bot.inventory.items().find(it=>it.type===def.id);
      if (!stack) {
        await withdrawFrom(tempChests,tempName,Math.min(64,Math.max(1,column.length-i)));
        stack = bot.inventory.items().find(it=>it.type===def.id);
      }
      if (!stack) throw new Error(`Temporary block stock ran out (${tempName}).`);
      const support = bot.blockAt(p.offset(0,-1,0));
      if (!support || support.boundingBox!=='block') throw new Error(`Cannot scaffold ${p}: no solid block beneath it.`);
      const route = await navigation.goTo(p,{label:'temporary scaffold',range:3});
      if (!route?.ok) throw new Error(route.message || `Cannot reach temporary scaffold position ${p}.`);
      await bot.equip(stack,'hand');
      await bot.lookAt(p.offset(0.5,0.5,0.5),true);
      await bot.placeBlock(support,new Vec3(0,1,0));
      current.scaffolds.push({x:p.x,y:p.y,z:p.z});
      await sleep(150);
    }
  }

  async function verifyAndSetState(entry, target) {
    let placed = bot.blockAt(target);
    if (!placed || placed.name !== entry.name) throw new Error(`Placement verification failed at ${target}: expected ${entry.name}, got ${placed?.name || 'air'}.`);
    if (entry.properties && entry.properties.delay != null && /repeater/.test(entry.name)) {
      for (let i=0;i<4;i++) {
        placed = bot.blockAt(target);
        const props = placed?.getProperties?.() || {};
        if (Number(props.delay) === Number(entry.properties.delay)) break;
        await bot.activateBlock(placed);
        await sleep(100);
      }
    }
    if (entry.properties && entry.properties.mode && /comparator/.test(entry.name)) {
      for (let i=0;i<2;i++) {
        placed = bot.blockAt(target);
        const props = placed?.getProperties?.() || {};
        if (props.mode === entry.properties.mode) break;
        await bot.activateBlock(placed);
        await sleep(100);
      }
    }
    placed = bot.blockAt(target);
    if (entry.stateId != null && placed?.stateId !== entry.stateId) {
      const actual = placed?.getProperties?.() || {};
      throw new Error(`Exact block-state mismatch at ${target} for ${entry.name}. Expected state ${entry.stateId} ${JSON.stringify(entry.properties || {})}; got ${placed?.stateId} ${JSON.stringify(actual)}. Build paused rather than leave an incorrectly facing/timed block.`);
    }
  }

  async function placeAt(entry, anchor, materialChests, tempChests, current, tempName) {
    const target = new Vec3(anchor.x+entry.x, anchor.y+entry.y, anchor.z+entry.z);
    let existing = bot.blockAt(target);
    if (!existing) throw new Error(`Target chunk is not loaded at ${target}; cannot safely build there.`);
    if (existing?.name === entry.name && (entry.stateId == null || existing.stateId === entry.stateId)) return 'already';
    if (!isAir(existing)) {
      if (existing.name !== entry.name || PROTECTED.test(existing.name) || existing.diggable === false) throw new Error(`Unexpected/protected obstruction ${existing.name} at ${target}.`);
      const clearRoute = await navigation.approachBlock(existing,{label:`replace incorrectly oriented ${entry.name}`});
      if (!clearRoute?.ok) throw new Error(clearRoute.message || `Cannot replace wrong-state ${entry.name} at ${target}.`);
      await inventory.equipToolFor(existing);
      await bot.dig(existing,'ignore');
      await sleep(250);
      existing = bot.blockAt(target);
      if (!isAir(existing)) throw new Error(`Could not clear wrong-state ${entry.name} at ${target}.`);
    }
    const def = bot.registry.itemsByName[entry.name];
    let stack = bot.inventory.items().find(i=>i.type===def.id);
    if (!stack) { await restock(entry.name, materialChests, target); stack = bot.inventory.items().find(i=>i.type===def.id); }
    if (!stack) throw new Error(`Missing ${entry.name} after restock.`);
    const sides = [
      {d:new Vec3(0,-1,0),f:new Vec3(0,1,0)}, {d:new Vec3(0,1,0),f:new Vec3(0,-1,0)},
      {d:new Vec3(1,0,0),f:new Vec3(-1,0,0)}, {d:new Vec3(-1,0,0),f:new Vec3(1,0,0)},
      {d:new Vec3(0,0,1),f:new Vec3(0,0,-1)}, {d:new Vec3(0,0,-1),f:new Vec3(0,0,1)}
    ];
    const approaches = [new Vec3(2,0,0),new Vec3(-2,0,0),new Vec3(0,0,2),new Vec3(0,0,-2)];
    let lastPlacementError = null;
    for (const side of sides) {
      const support = bot.blockAt(target.plus(side.d));
      if (!support || support.boundingBox !== 'block') continue;
      for (const offset of approaches) {
        if (current.cancelled) throw new Error('Build cancelled during block placement.');
        const stand = target.plus(offset);
        const route = await navigation.goTo(stand,{label:`position for ${entry.name}`,range:1});
        if (!route?.ok) continue;
        stack = bot.inventory.items().find(i=>i.type===def.id);
        if (!stack) { await restock(entry.name,materialChests,target); stack=bot.inventory.items().find(i=>i.type===def.id); }
        if (!stack) throw new Error(`Missing ${entry.name} after restocking.`);
        try {
          await bot.equip(stack,'hand');
          await bot.placeBlock(support,side.f);
          await sleep(120);
          await verifyAndSetState(entry,target);
          return 'placed';
        } catch (err) {
          lastPlacementError = err;
          const wrong = bot.blockAt(target);
          if (wrong && wrong.name===entry.name) {
            try { await inventory.equipToolFor(wrong); await bot.dig(wrong,'ignore'); await sleep(350); } catch (digErr) {
              throw new Error(`Could not remove an incorrectly oriented ${entry.name} at ${target}: ${digErr.message}`);
            }
          }
        }
      }
    }
    await ensureTemporarySupport(target,tempChests,tempName,current);
    const fallbackRoute = await navigation.goTo(target,{label:`temporary-supported placement ${target}`,range:3});
    if (!fallbackRoute?.ok) throw new Error(fallbackRoute.message || `Cannot reach temporary-supported target ${target}.`);
    const support = bot.blockAt(target.offset(0,-1,0));
    if (!support || support.boundingBox !== 'block') throw new Error(`Temporary support did not create a solid block below ${target}.`);
    const freshStack = bot.inventory.items().find(i=>i.type===def.id);
    if (!freshStack) { await restock(entry.name,materialChests,target); }
    await bot.equip(bot.inventory.items().find(i=>i.type===def.id),'hand');
    await bot.lookAt(target.offset(0.5,0.5,0.5),true);
    await bot.placeBlock(support,new Vec3(0,1,0));
    await sleep(120);
    try { await verifyAndSetState(entry,target); return 'placed'; } catch (err) { throw new Error(`${lastPlacementError?.message || 'No valid placement side found.'} Temporary support attempt also failed: ${err.message}`); }
  }

  async function start({ anchor, materialChests, toolsChests, temporaryChests, temporaryChest, temporaryBlock = 'cobblestone', clearArea = true, delayMs = 180 }) {
    if (!blueprint) throw new Error('Upload a schematic from the dashboard first.');
    if (job || preparing) throw new Error('A build is already running or preparing.');
    if (!bot.entity) throw new Error('Bot is not spawned.');
    const base = {x:Number(anchor?.x),y:Number(anchor?.y),z:Number(anchor?.z)};
    if (!Object.values(base).every(Number.isInteger) || base.y < -64 || base.y > 320 || base.y + blueprint.size.y - 1 > 320 || Math.abs(base.x)>30000000 || Math.abs(base.z)>30000000) throw new Error('Build anchor coordinates are invalid or the schematic would exceed world height.');
    const materials = (Array.isArray(materialChests)?materialChests:[]).map(asPos);
    const tools = (Array.isArray(toolsChests)?toolsChests:[]).map(asPos);
    const tempInput = Array.isArray(temporaryChests) ? temporaryChests : (Array.isArray(temporaryChest) ? temporaryChest : []);
    const tempChests = tempInput.map(asPos);
    if (!materials.length || !tools.length || !tempChests.length) throw new Error('Set material chest(s), tools/armour chest(s), and temporary-block chest coordinates.');
    if (!bot.registry.itemsByName[temporaryBlock]) throw new Error(`Unknown temporary block item: ${temporaryBlock}.`);
    if (!Number.isInteger(delayMs) || delayMs<100 || delayMs>2000) throw new Error('Placement delay must be 100–2000 ms.');
    preparing = true;
    const current = {cancelled:false,completed:0,total:blueprint.blocks.length,cleared:0,scaffolds:[],phase:'preparing'};
    job = current;
    try {
      await prepareTools(tools);
      for (const m of blueprint.materials) {
        const need = Math.max(0,m.count-itemCount(m.name));
        const available = await countAcross(materials,m.name);
        if (need>available) throw new Error(`Material shortage: ${m.name} needs ${need} more; chests contain ${available}.`);
      }
      let tempNeed = 0;
      let maxGap = 0;
      const lowestBlockByColumn = new Map();
      for (const entry of blueprint.blocks) {
        const key = `${entry.x},${entry.z}`;
        const previous = lowestBlockByColumn.get(key);
        if (previous === undefined || entry.y < previous) lowestBlockByColumn.set(key,entry.y);
      }
      for (const [key,lowestY] of lowestBlockByColumn) {
        const [x,z] = key.split(',').map(Number);
        let y = base.y + lowestY - 1;
        let gap = 0;
        let foundGround = false;
        while (y >= Math.max(-64, base.y + lowestY - 65)) {
          const ground = bot.blockAt(new Vec3(base.x+x,y,base.z+z));
          if (ground && ground.boundingBox === 'block') { foundGround = true; break; }
          gap++; y--;
        }
        // A column may be supported by another schematic block instead of terrain.
        // Count only columns where a ground anchor was found; runtime placement
        // will still stop safely if a required scaffold has no solid anchor.
        if (foundGround && gap <= 64) { tempNeed += gap; maxGap = Math.max(maxGap,gap); }
      }
      tempNeed = Math.max(1,tempNeed);
      const tempAvailable = await countAcross(tempChests,temporaryBlock);
      if (tempAvailable < tempNeed) throw new Error(`Temporary-block chests need at least ${tempNeed} ${temporaryBlock} for the estimated foundation support (max drop ${maxGap}); found ${tempAvailable}.`);
      current.phase='clearing';
      if (clearArea) await clearFootprint(base,current);
      current.phase='building';
      const ordered=[...blueprint.blocks].sort((a,b)=>a.y-b.y||a.z-b.z||a.x-b.x);
      for (const entry of ordered) {
        if (current.cancelled) break;
        if (!bot.entity || bot.health<=0) throw new Error('Bot died or disconnected during construction.');
        await placeAt(entry,base,materials,tempChests,current,temporaryBlock);
        current.completed++;
        if (current.completed%10===0||current.completed===current.total) say(`Build progress ${current.completed}/${current.total}; cleared ${current.cleared}.`);
        await sleep(delayMs);
      }
      if (current.cancelled) return {ok:false,message:`Build stopped at ${current.completed}/${current.total}; temporary scaffolds remain at the site for safety.`};
      current.phase='removing temporary supports';
      let keptScaffolds = 0;
      for (const c of [...current.scaffolds].reverse()) {
        const p = new Vec3(c.x,c.y,c.z), block = bot.blockAt(p);
        if (!block || isAir(block)) continue;
        const above = bot.blockAt(p.offset(0,1,0));
        if (above && !isAir(above) && SUPPORT_DEPENDENT.test(above.name)) { keptScaffolds++; continue; }
        const route = await navigation.approachBlock(block,{label:'remove temporary scaffold'});
        if (!route?.ok) throw new Error(`Build complete but could not reach temporary support at ${p}; scaffold remains.`);
        await inventory.equipToolFor(block);
        await bot.dig(block,'ignore');
        await sleep(180);
      }
      return {ok:true,message:`Build finished ${current.completed}/${current.total}; removed ${current.scaffolds.length-keptScaffolds} temporary supports and retained ${keptScaffolds} where a placed block needs support. Every placed block state ID was checked; any unrepresentable state would have stopped the build.`};
    } finally { job=null; preparing=false; }
  }

  function stop() { if (!job) return false; job.cancelled=true; navigation.stop(); return true; }
  return {load,summary,start,stop,isBusy:()=>!!job,getProgress:()=>job?{completed:job.completed,total:job.total,phase:job.phase,cleared:job.cleared}:null};
}
module.exports={createBuilder};
