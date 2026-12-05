import test from 'node:test';
import assert from 'node:assert/strict';
import {World, DAY, W, H, RECIPES, ITEMS, BLOCKS, toolVertex, entityMesh} from '../../minecraft/game.js';

function advance(world,seconds,controls={}) {
  for(let i=0;i<Math.round(seconds*60);i++) world.update(1/60,controls);
}
function fixture() {
  const world=new World('regression');
  /* 世界存储已改成「分块式」（worldgen 路线）：没有 world.blocks / world.surface
     这两张扁平数组了，改用 setRaw 直接铺方块 + legacySurface 覆盖地表高度。
     setRaw 不触发流体调度，所以这个回归套件不会被流体逻辑干扰。 */
  for(let y=0;y<50;y++)for(let x=0;x<W;x++)world.setRaw(x,y,0);
  for(let y=50;y<H;y++)for(let x=0;x<W;x++)world.setRaw(x,y,y===H-1?4:3);
  world.legacySurface=new Map();for(let x=0;x<W;x++)world.legacySurface.set(x,50);
  world.player.x=40;world.player.y=48.2;world.mobs=[];return world;
}
function recipe(id) {return RECIPES.find(r=>r.out===id);}

test('DAY uses seconds: 1200 simulation steps are 20 seconds, one day is 72000 steps',()=>{
  const world=fixture();world.mode='creative';const start=world.time;
  advance(world,20);assert.ok(Math.abs(world.time-start-20)<.00001);assert.equal(world.night(),false);
  advance(world,DAY-20);assert.ok(Math.abs(world.time-start-DAY)<.00001);assert.equal(world.night(),false);
  assert.equal(DAY,20*60);
});

test('workbench, wood pickaxe, cobblestone and furnace require real materials and tools',()=>{
  const world=fixture();world.add('oak_log',3);
  for(let i=0;i<3;i++)assert.equal(world.craft(recipe('oak_planks')),true);
  assert.equal(world.count('oak_log'),0);assert.equal(world.count('oak_planks'),12);
  assert.equal(world.craft(recipe('crafting_table_front')),true);
  assert.equal(world.craft(recipe('stick')),true);
  assert.equal(world.craft(recipe('wooden_pickaxe')),false,'tool crafting must require a nearby workbench');
  world.selected=world.inventory.findIndex(s=>s?.id==='crafting_table_front');
  assert.equal(world.place(39,49),true);assert.equal(world.count('crafting_table_front'),0);
  assert.equal(world.craft(recipe('wooden_pickaxe')),true);
  world.selected=world.inventory.findIndex(s=>s?.id==='wooden_pickaxe');
  for(let i=0;i<8;i++){
    world.set(41,49,3);for(let frame=0;frame<75;frame++)world.mine(41,49,1/60);
    assert.equal(world.get(41,49),0);advance(world,.3,{right:true});advance(world,.4);advance(world,.3,{left:true});
  }
  assert.equal(world.count('cobblestone'),8);assert.equal(world.held().dur,51);
  assert.equal(world.craft(recipe('furnace_front')),true);assert.equal(world.count('cobblestone'),0);
  world.selected=world.inventory.findIndex(s=>s?.id==='furnace_front');assert.equal(world.place(41,49),true);
  world.add('raw_iron',1);world.add('coal',1);assert.equal(world.smelt('raw_iron'),true);
  assert.equal(world.count('raw_iron'),0);assert.equal(world.count('coal'),0);
  advance(world,10.1);assert.equal(world.furnaces['41,49'].output,'iron_ingot');
  world.collectSmelt();assert.equal(world.count('iron_ingot'),1);
});

test('wrong tool does not drop ore, blocked targets and body-intersecting placement are rejected',()=>{
  const w=fixture();w.set(41,49,9);for(let i=0;i<901;i++)w.mine(41,49,1/60);
  assert.equal(w.get(41,49),0);assert.equal(w.drops.length,0);
  w.add('dirt',4);w.selected=0;assert.equal(w.place(40,49),false);
  w.set(41,48,3);w.set(41,49,3);assert.equal(w.reachable(43,49),false);
});

test('save roundtrip preserves terrain, inventory, furnace progress and dropped items',()=>{
  const w=fixture();w.add('wooden_pickaxe');w.set(41,49,14);w.add('sand');w.add('coal');w.smelt('sand');advance(w,4);
  w.drop('diamond',2,45,49);const data=w.serialize(),restored=World.restore(JSON.parse(JSON.stringify(data)));
  assert.deepEqual(restored.inventory,w.inventory);
  /* 分块式存档只写「玩家改过的区块」，逐格比对改动区即可（整张扁平数组已不存在）。 */
  for(let x=36;x<=48;x++)for(let y=46;y<=54;y++)assert.equal(restored.get(x,y),w.get(x,y));
  assert.equal(restored.furnaces['41,49'].input,'sand');assert.ok(restored.furnaces['41,49'].progress>3.9);
  assert.equal(restored.drops[0].n,2);advance(restored,6.2);assert.equal(restored.furnaces['41,49'].output,'glass');
  /* 区块压缩数据被破坏时必须明确报错，而不是静默读成空气。 */
  const broken=JSON.parse(JSON.stringify(data));Object.values(broken.chunks)[0].blocks=[3];
  assert.throws(()=>World.restore(broken),/方块/);
});

test('death drops inventory, respawn restores life and does not duplicate items',()=>{
  const w=fixture();w.add('diamond',3);w.damage(20,'test');assert.equal(w.player.health,0);assert.equal(w.count('diamond'),0);
  assert.equal(w.drops.reduce((sum,d)=>sum+d.n,0),3);w.respawn();assert.equal(w.player.health,20);assert.equal(w.count('diamond'),0);
});


test('tool handle stays in the palm at every swing angle with a fixed model scale',()=>{
  for(const a of [-.3,-.8,-1.72,0,.3]){
    const p=toolVertex(4.5,12.5,0,a);
    assert.equal(p.x,-6);assert.ok(Math.abs(p.y-(24-10*Math.cos(a)))<1e-9);
    assert.ok(Math.abs(p.z+10*Math.sin(a))<1e-9);
    const tip=toolVertex(12.5,4.5,0,a);
    assert.ok(Math.abs(Math.hypot(tip.y-p.y,tip.z-p.z)-Math.sqrt(72))<1e-9);
  }
});
test('new diamond tools and reversible resource blocks have real recipes',()=>{
  const w=fixture();w.set(41,49,13);
  for(const tool of ['axe','sword','shovel']){
    w.add('diamond',3);w.add('stick',2);assert.equal(w.craft(recipe('diamond_'+tool)),true);
    assert.equal(ITEMS['diamond_'+tool].durability,1561);
  }
  for(const [block,item]of [['iron_block','iron_ingot'],['diamond_block','diamond'],['coal_block','coal']]){
    w.inventory.fill(null);w.add(item,9);assert.equal(w.craft(recipe(block)),true);
    assert.equal(w.count(item),0);assert.equal(w.count(block),1);
    assert.equal(w.craft(RECIPES.find(r=>r.out===item&&r.needs[block])),true);
    assert.equal(w.count(item),9);assert.equal(w.count(block),0);
  }
  for(const id of ['stone_bricks','sandstone','smooth_stone'])assert.ok(BLOCKS.some(b=>b.id===id));
});
test('charcoal reserves input, consumes enough fuel and survives save/reload',()=>{
  const w=fixture();w.set(41,49,14);w.add('oak_log');
  assert.equal(w.smelt('oak_log'),false);assert.equal(w.count('oak_log'),1);
  w.add('stick');assert.equal(w.smelt('oak_log'),false);assert.equal(w.count('stick'),1);
  w.add('stick');assert.equal(w.smelt('oak_log'),true);assert.equal(w.count('stick'),0);assert.equal(w.count('oak_log'),0);
  advance(w,10.2);assert.equal(w.furnaces['41,49'].output,'charcoal');w.collectSmelt();
  w.add('cobblestone');assert.equal(w.smelt('cobblestone'),true);advance(w,10.2);w.collectSmelt();
  assert.equal(w.count('stone'),1);assert.equal(w.smelt('stone'),true);advance(w,10.2);w.collectSmelt();assert.equal(w.count('smooth_stone'),1);
  w.furnaces['41,49'].fuel=0;w.add('coal_block');w.add('sand');assert.equal(w.smelt('sand'),true);
  const saved=World.restore(JSON.parse(JSON.stringify(w.serialize())));
  assert.equal(saved.furnaces['41,49'].fuel,800);
});


test('v3 expansion preserves buildings, water sources and player inventory in place',()=>{
  const src=fixture(),width=640,height=160;
  const encode=arr=>{const a=[];let v=arr[0],n=0;for(const x of arr){if(x===v)n++;else{a.push(v,n);v=x;n=1;}}a.push(v,n);return a;};
  const blocks=new Uint16Array(width*height),natural=new Uint8Array(width*height),water=new Uint8Array(width*height);
  for(let x=0;x<width;x++)blocks[50*width+x]=3;
  blocks[49*width+42]=21;blocks[49*width+44]=17;water[49*width+44]=8;
  const waterFlat=49*width+44;
  /* 只给 v3 真正拥有的字段：从 v6 的 serialize() 起手会带上 fluid/chunks 等
     新字段，测的就不是「老存档迁移」了。 */
  const data={
    version:3,seed:'regression',mode:'survival',
    player:{x:42.5,y:48.2,health:20,food:20},
    inventory:Array(36).fill(null),time:120,elapsed:0,selected:0,
    blocks:encode(blocks),natural:encode(natural),water:encode(water),
    surface:Array(width).fill(50),waterSources:[waterFlat],
  };
  data.inventory[0]={id:'diamond',n:17};
  const restored=World.restore(data);
  /* 旧世界 160 行、新世界 256 行：整体下移 H-oldH=96 行，底对齐底。 */
  const off=H-height;
  assert.equal(restored.get(42,49+off),21);assert.equal(restored.get(44,49+off),17);
  /* 老档的水量 8 + waterSources 必须变成「源头」（packFluid），
     否则会被流体引擎当成流动水重新结算，湖会慢慢漏光。 */
  const src44=restored.fluidGet(44,49+off);
  assert.ok(src44);assert.equal(src44.amount,8);assert.equal(src44.isSource,true);
  assert.equal(restored.count('diamond'),17);
  assert.equal(restored.surfaceAt(400),50+off);
  assert.equal(restored.migrated,true);
  assert.equal(restored.legacyImport.width,width);
  /* 迁移后玩家还在原位（y 同样加 oldYOffset；落在移过来的地表上，可能被顶起 1 行） */
  assert.equal(Math.floor(restored.player.x),42);
  assert.ok(Math.abs(restored.player.y-(48+off))<=1,`player y ${restored.player.y}`);
});

test('catalog blocks above 255 survive placement, mining and v4 saves',()=>{
  const w=fixture();const index=BLOCKS.findIndex((b,i)=>i>255&&b.hard<Infinity);assert.ok(index>255);
  w.set(2000,49,index);w.add(BLOCKS[index].id,4);
  const restored=World.restore(JSON.parse(JSON.stringify(w.serialize())));assert.equal(restored.get(2000,49),index);assert.equal(restored.count(BLOCKS[index].id),4);
  assert.ok(Object.keys(ITEMS).length>1300);
});
test('supported spawn eggs spawn a live mob and consume the item',()=>{
  const w=fixture();w.add('cow_spawn_egg');w.selected=0;
  assert.equal(w.place(42,48),true);assert.equal(w.mobs[0].type,'cow');assert.equal(w.count('cow_spawn_egg'),0);
});

test('gameplay events emit bounded, short-lived visual particles',()=>{
  const w=fixture();
  w.blockParticles('stone',41.5,49.5);assert.equal(w.particles.length,12);
  w.hitParticles(41.5,48.5,true);assert.ok(w.particles.some(p=>p.kind==='crit'));
  w.damage(2,'test');assert.ok(w.particles.some(p=>p.kind==='hurt'));
  while(w.particles.length<479)w.particle('hit',41,49,1,{life:.05});
  w.particle('hit',41,49,9);assert.equal(w.particles.length,480,'particle cap protects frame time');
  advance(w,2);assert.equal(w.particles.length,0,'expired particles are not retained');
  assert.equal(w.serialize().particles,undefined,'visual particles do not bloat saves');
});

/* 世界在 X 方向是无限的（安全范围 ±2^25）：旧代码里还有一批按 W=4096 判边界的
   地方，走过 4096 之后就挖不动、放不了、箭也活不过 x=4100。这几条用例守住它。 */
test('infinite world: interaction works far beyond the old 4096 boundary',()=>{
  const w=fixture();
  for(const px of [5000,-40]){
    w.player.x=px;w.player.y=48.2;w.player.vx=0;w.player.vy=0;
    w.setRaw(px+1,49,3);
    assert.equal(w.get(px+1,49),3);
    assert.equal(w.reachable(px+1,49),true,`reachable at ${px+1}`);
    w.add('dirt',2);w.selected=w.inventory.findIndex(s=>s?.id==='dirt');
    w.setRaw(px+1,49,0);w.setRaw(px+1,50,3);    // 清空目标格，保留脚下的支撑
    assert.equal(w.place(px+1,49),true,`place at ${px+1}`);
    assert.equal(w.get(px+1,49),BLOCKS.findIndex(b=>b.id==='dirt'));
  }
});
test('renderer never triggers chunk generation (no worldgen stall inside a frame)',()=>{
  const w=fixture();
  const before=w.wg.chunks.size;
  const x=200000;                        // 远在世界生成半径之外
  assert.equal(w.getRender(x,100),0);
  assert.equal(w.wg.chunks.size,before,'getRender must not generate chunks');
  w.get(x,100);                          // 普通读取才会加载
  assert.ok(w.wg.chunks.size>before);
});


test('creatures never fall back to the missing-texture sheet',()=>{
  const types=['steve','zombie','creeper','skeleton','villager','spider','enderman','slime','pig','cow','sheep','chicken','rabbit','wolf','bat'];
  for(const type of types){
    const boxes=entityMesh(type,0,0,null,null,null,false);
    assert.ok(boxes.length>0,type+' has no mesh');
    const bad=boxes.filter(b=>b.texture==='__missing_mob');
    assert.equal(bad.length,0,type+' still samples the magenta placeholder');
  }
  // 苦力怕用真贴图，四个部件都该指向 creeper.png
  assert.ok(entityMesh('creeper',0,0,null,null,null,false).every(b=>b.texture==='creeper'));
});

/* ── 2026-12-05：箱子 / 门 / 农业 / 床 ─────────────────────────────── */
const blockId=id=>BLOCKS.findIndex(b=>b.id===id);
function flat(w,x=40){w.setRaw(x,49,0);w.setRaw(x,50,3);}

test('chests hold 27 slots, roll structure loot once and survive a save',()=>{
  const w=fixture();const chestId=blockId('chest');flat(w,41);
  w.set(41,49,chestId);
  const loot=w.chestAt(41,49);
  assert.equal(loot.length,27);
  assert.ok(loot.filter(Boolean).length>=1,'a generated chest should contain loot');
  assert.equal(w.chestAt(41,49),loot,'opening twice must not reroll');
  loot[3]={id:'diamond',n:2};
  const restored=World.restore(JSON.parse(JSON.stringify(w.serialize())));
  assert.deepEqual(restored.chests['41,49'][3],{id:'diamond',n:2});
  // 玩家放下的箱子是空的，不会被当成宝箱
  w.add('chest',1);w.selected=w.inventory.findIndex(s=>s?.id==='chest');flat(w,38);
  assert.equal(w.place(38,49),true);
  assert.deepEqual(w.chests['38,49'],Array(27).fill(null));
});

test('doors toggle between solid and passable and drop exactly one item',()=>{
  const w=fixture();flat(w,44);
  w.set(44,49,blockId('oak_door_lower'));w.set(44,48,blockId('oak_door_upper'));
  assert.equal(w.solid(44,49),true);assert.equal(w.solid(44,48),true);
  assert.equal(w.toggleDoor(44,49),true);
  assert.equal(w.solid(44,49),false);assert.equal(w.solid(44,48),false);
  w.player.x=44;w.player.y=47.5;                // 人站在门口：不允许关门
  assert.equal(w.toggleDoor(44,49),false);
  w.player.x=30;
  assert.equal(w.toggleDoor(44,49),true);
  const before=w.drops.length;
  w.destroyBlock(44,48,true);
  assert.equal(w.get(44,48),0);assert.equal(w.get(44,49),0);
  assert.equal(w.drops.length,before+1);assert.equal(w.drops.at(-1).id,'oak_door');
});

test('wheat plants on farmland, grows in stages and harvests into wheat and seeds',()=>{
  const w=fixture();flat(w,45);
  w.set(45,49,blockId('farmland'));
  assert.equal(w.plantWheat(45,49),true);
  assert.equal(BLOCKS[w.get(45,48)].id,'wheat_stage0');
  assert.equal(w.growWheat(45,48,3),true);
  assert.equal(BLOCKS[w.get(45,48)].id,'wheat_stage3');
  w.player.x=45;w.player.y=47.5;
  const before=w.drops.length;
  w.destroyBlock(45,48,true);
  const drops=w.drops.slice(before).map(d=>d.id);
  assert.ok(drops.includes('wheat'),'mature wheat drops wheat');
  assert.ok(drops.includes('wheat_seeds'),'mature wheat drops seeds');
  const bread=RECIPES.find(r=>r.out==='bread');
  assert.ok(bread,'bread recipe exists');
  assert.deepEqual(bread.needs,{wheat:3});
});

test('sleeping only works at night and moves the respawn point to the bed',()=>{
  const w=fixture();flat(w,46);
  w.set(46,49,blockId('bed'));
  w.time=DAY*.2;
  assert.equal(w.sleepAt(46,49).ok,false,'daytime naps are rejected');
  w.time=DAY*.7;
  const r=w.sleepAt(46,49);
  assert.equal(r.ok,true);
  assert.ok(w.time%DAY<DAY*.1,'time jumps to the next morning');
  assert.deepEqual(w.spawn,{x:46,y:47});
});

test('village huts stay above sea level, keep spacing and have a walkable doorway',()=>{
  const w=new World('VILLAGE1');
  let hit=null;
  for(let cx=0;cx<3000&&!hit;cx++){
    const xs=w.wg.structures.villageHutXs(cx,x=>w.wg.terrain.groundY(x),x=>w.wg.biomeAt(x));
    if(xs.length)hit={cx,xs};
  }
  assert.ok(hit,'VILLAGE1 finds a village');
  for(const x of hit.xs){
    for(let dx=0;dx<5;dx++)assert.ok(w.wg.terrain.groundY(x+dx)>64,`hut column ${x+dx} is above sea level`);
    assert.ok(w.wg.biomeAt(x+2)!==null);
  }
  for(let i=1;i<hit.xs.length;i++)assert.ok(Math.abs(hit.xs[i]-hit.xs[i-1])>=6,'huts do not overlap');
  for(let k=hit.cx-1;k<=hit.cx+1;k++)w.wg.getChunk(k);
  const roof=w.groundAt(hit.xs[0]);
  assert.equal(w.get(hit.xs[0]+2,roof+1),0,'door lower half is air');
  assert.equal(w.get(hit.xs[0]+2,roof+2),0,'door upper half is air');
  assert.equal(BLOCKS[w.get(hit.xs[0]+1,roof+2)].id,'glass','front wall has a window');
});

