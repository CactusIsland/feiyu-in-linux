// Small persistent simulation: no model calls, no extra process, one 30-second timer.
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export const GOODS = [
 {id:'rice',name:'大米',icon:'🌾',price:3}, {id:'egg',name:'鸡蛋',icon:'🥚',price:4},
 {id:'tomato',name:'番茄',icon:'🍅',price:3}, {id:'greens',name:'青菜',icon:'🥬',price:2},
 {id:'fish',name:'鲜鱼',icon:'🐟',price:8}, {id:'milk',name:'牛奶',icon:'🥛',price:5}
];
export const RECIPES=[
 {id:'rice',name:'香喷喷白米饭',icon:'🍚',ingredients:{rice:1},seconds:12,clip:'吃白饭'},
 {id:'eggRice',slot:'lunch',name:'黄金蛋炒饭',icon:'🍳',ingredients:{rice:1,egg:1},seconds:20,clip:'吃午餐'},
 {id:'tomatoEgg',name:'番茄炒蛋',icon:'🍅',ingredients:{tomato:2,egg:1},seconds:18,clip:'吃晚餐'},
 {id:'fishSoup',slot:'leisure',name:'鲜鱼蔬菜汤',icon:'🍲',ingredients:{fish:1,greens:1},seconds:25,clip:'涮火锅'},
 {id:'breakfast',slot:'morning',name:'元气早餐',icon:'🥛',ingredients:{egg:1,milk:1},seconds:15,clip:'吃早餐'},
 {id:'eggSoup',name:'青菜蛋花汤',icon:'🥣',ingredients:{greens:1,egg:1},seconds:18,clip:'涮火锅'},
 {id:'greenRice',name:'青菜拌饭',icon:'🥬',ingredients:{greens:1,rice:1},seconds:16,clip:'吃午餐'},
 {id:'tomatoFish',name:'番茄炖鱼',icon:'🍅',ingredients:{tomato:1,fish:1},seconds:24,clip:'吃晚餐'}
];
export const ROUTINES=[
 {id:'morning',name:'元气早晨',hours:'09:00–10:00',steps:[['bath','idle','晨间刷牙','起床后先去洗漱'],['kitchen','idle','碎碎念-擦桌碎碎念','收拾一下厨房'],['kitchen','eat','吃早餐','慢慢吃早餐'],['balcony','balcony','超大伸懒腰','去阳台伸个懒腰']]},
 {id:'focus',name:'专注的一天',hours:'10:00–12:00 / 14:00–18:00',steps:[['study','work','写代码','坐到电脑前写代码'],['study','work','工作状态-思考冒泡','遇到问题，想一想'],['study','work','轻快记录','把灵感记在本子上'],['balcony','balcony','东张西望','工作一阵，出来透透气']]},
 {id:'lunch',name:'下厨与午休',hours:'12:00–14:00',steps:[['kitchen','idle','碎碎念-擦桌碎碎念','准备午饭'],['kitchen','eat','吃午餐','午饭时间到了'],['living','sofa','摇扇纳凉','午后在沙发上歇一会儿']]},
 {id:'leisure',name:'自由的傍晚',hours:'18:00–22:30',steps:[['balcony','balcony','凭空生花','照顾阳台上的花'],['living','idle','可爱宅舞','在客厅跳一小段舞'],['kitchen','eat','吃晚餐','吃一顿热乎乎的晚饭'],['living','idle','撸猫','和小猫玩一会儿'],['study','work','原地专心玩魔方','给自己找点乐子']]},
 {id:'night',name:'晚安仪式',hours:'22:30–09:00',steps:[['bath','bath','悠闲哼歌','洗个舒服的热水澡'],['bedroom','idle','哈欠连天','睡前伸伸懒腰'],['bedroom','sleep','睡觉第二段','关灯，钻进被窝睡觉']]},
 {id:'companion',name:'一起玩吧',hours:'陪玩时',steps:[['living','idle','女仆屈膝礼仪','欢迎你来陪她'],['living','idle','三球抛接','给你表演抛接小球'],['living','idle','下五子棋','摆好棋盘等你一起玩'],['balcony','balcony','鲸鱼吐泡泡特效','和你一起看阳台上的小泡泡']]}
];

export const LEGACY_ACTIONS=['睡觉第二段','睡觉第三段','认真工作','工作思考','工作摸鱼','开始工作','工作被打扰','长时间工作看表','工作结束','迷糊犯困','吃小鱼干','吃盒饭'];
export const DEFAULT_BINDINGS={
 'event:pat':'点击回应-开心跃动','event:drag':'被鼠标拖拽悬空反馈','event:walk':'螃蟹走路',
 'mode:idle':'待机呼吸休闲','mode:sleep':'睡觉第二段','mode:work':'写代码','mode:eat':'吃白饭',
 'mode:sofa':'摇扇纳凉','mode:bath':'悠闲哼歌','mode:balcony':'东张西望',
 'hall:鞋柜':'女仆屈膝礼仪','hall:门口':'点击回应-元气挥手',
 'bedroom:床':'睡觉第二段','bedroom:衣柜':'整体换装试色',
 'study:电脑桌':'写代码','study:书架':'轻快记录',
 'living:沙发':'摇扇纳凉','living:茶几':'原地专心玩魔方','living:电视':'摇扇纳凉',
 'kitchen:餐桌':'吃午餐','kitchen:灶台':'碎碎念-擦桌碎碎念','kitchen:冰箱':'是啊，吃什么',
 'bath:浴缸':'悠闲哼歌','bath:洗衣机':'工作状态-忙碌点按',
 'balcony:小圆桌':'悠闲哼歌','balcony:花架':'凭空生花',
 ...Object.fromEntries(ROUTINES.flatMap(r=>r.steps.map((s,i)=>['routine:'+r.id+':'+i,s[2]]))),
 ...Object.fromEntries(RECIPES.map(r=>['recipe:'+r.id,r.clip]))
};

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const localDay = at => Math.floor((at + 8 * 3600000) / DAY) * DAY - 8 * 3600000;
const clock = at => new Date(at + 8*3600000).toISOString().slice(11,16);
const dayAndTime = at => new Date(at + 8*3600000).toISOString().slice(5,16).replace('T',' ');
const mealNames = {morning:'早餐', lunch:'午餐', leisure:'晚餐'};
const byId = id => RECIPES.find(r => r.id === id);
const tasteLabels = {like:'常吃', less:'少做', neutral:'随意'};
const alternatives = new Map([
 ['米饭','rice'],['白饭','rice'],['白米饭','rice'],['蛋炒饭','eggRice'],['炒饭','eggRice'],
 ['鱼汤','fishSoup'],['早餐','breakfast'],['蛋花汤','eggSoup'],['拌饭','greenRice'],
]);
function findRecipe(word) {
 const name = String(word || '').trim();
 return RECIPES.find(r => r.name === name || r.id === name || r.id === alternatives.get(name));
}
function hasIngredients(recipe, pantry) {
 return Object.entries(recipe.ingredients).every(([id,count]) => (pantry[id] || 0) >= count);
}

// 自主行为只从熟食和现有食材中挑选。口味由主人明确设置，不把多次投喂推断成永久喜好。
function selectDish(data, entries, plan) {
 const prepared = RECIPES.filter(r => data.dishes[r.id] > 0);
 const ready = prepared.length > 0;
 if (!ready && data.cooking) {
  const dish = byId(data.cooking.recipe);
  return dish ? {id:dish.id, name:dish.name, ready:false, cooking:true, reason:'正在锅里'} : null;
 }
 let choices = ready ? prepared : RECIPES.filter(r => hasIngredients(r,data.pantry));
 if (!choices.length) return null;
 const recent = entries.slice(-6).reverse().map(e => e.dishId);
 const last = recent[0];
 const changed = choices.length > 1 && choices.some(r => r.id === last);
 if (changed) choices = choices.filter(r => r.id !== last);
 // 有其他选择时，少做的菜留作备用；已有的熟食仍优先于动用新食材。
 const normal = choices.filter(r => data.tastes[r.id] !== 'less');
 if (normal.length) choices = normal;
 const score = recipe => {
  const id = recipe.id;
  let value = data.tastes[id] === 'like' ? 7 : 0;
  if (plan?.mealAt && recipe.slot === plan.routine) value += 5;
  if (id === 'rice' && !ready) value -= 5;
  // 最近吃过的菜逐渐恢复优先级，同样条件下先消耗存量足的原料。
  for (let i=0;i<recent.length;i++) if (recent[i] === id) value -= 8-i;
  if (ready) value += Math.min(3, data.dishes[id] - 1);
  else {
   const needs = Object.entries(recipe.ingredients);
   value += needs.reduce((s,[k,n])=>s+Math.min(3,data.pantry[k]-n),0) / needs.length;
  }
  return value;
 };
 const dish = choices.sort((a,b)=>score(b)-score(a))[0];
 const reason = ready ? '餐柜里有现成的' : changed ? '换换口味'
  : data.tastes[dish.id] === 'like' ? '标记为常吃'
  : plan?.mealAt && dish.slot === plan.routine ? '适合' + mealNames[plan.routine]
  : '现有食材就够了';
 return {id:dish.id, name:dish.name, ready, cooking:false, reason};
}

// 只在没有现成可吃或可做的餐点时估算补货，永远不调用买菜或领币操作。
function shoppingHint(data) {
 const options = RECIPES.map(recipe => {
  const items = [];
  let cost = 0;
  for (const [id,needed] of Object.entries(recipe.ingredients)) {
   const count = needed - (data.pantry[id] || 0);
   if (count <= 0) continue;
   const good = GOODS.find(g=>g.id===id);
   cost += good.price * count;
   items.push(good.name+'×'+count);
  }
  return {recipe, items, cost};
 });
 options.sort((a,b) => a.cost-b.cost ||
  Number(a.recipe.id==='rice')-Number(b.recipe.id==='rice') || a.items.length-b.items.length);
 const best = options[0];
 return '做'+best.recipe.name+'还差'+best.items.join('、')+'，补齐需要 '+best.cost+' 鱼币。';
}

function wantsMeal({body, plan, now, lastMeal, entries, routine, mode}) {
 if (now - lastMeal <= 20*MINUTE || plan?.routine === 'night') return false;
 const automatic = entries.filter(e=>e.source === 'body');
 if (now - (automatic.at(-1)?.at || 0) < 90*MINUTE) return false;
 if (automatic.filter(e=>e.at >= localDay(now)).length >= 4) return false;
 if (plan?.mealAt && automatic.some(e => e.at >= plan.mealAt - 20*MINUTE)) return false;
 if (body.hunger > 65) return true;
 // 主人提前喂过的饭也计入本餐。固定场景和陪伴模式共用餐时，不能每轮动画都开饭。
 return Boolean(plan?.mealAt && body.hunger >= 25 && lastMeal < plan.mealAt - 20*MINUTE
   && (routine !== 'schedule' || mode === 'eat'));
}

export function createLifestyle({api,dir,getScene,setScene,setAct,feedRice,logEvent,getLastCommand}) {
 const file=join(dir,'home-life.json');let data;
 if (existsSync(file)) {
   try { data = JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')); } catch {}
   if (!data || typeof data !== 'object' || Array.isArray(data) ||
       (data.bindings !== undefined && (!data.bindings || typeof data.bindings !== 'object' || Array.isArray(data.bindings)))) {
     throw new Error('小家状态无法读取，已保留原文件');
   }
 }
 data={version:1,coins:120,pantry:{rice:4,egg:2,tomato:2,greens:2,fish:1,milk:1},dishes:{},cooking:null,bindings:{},auto:{enabled:true,routine:'schedule',step:0,nextAt:Date.now()+120000,pauseUntil:0,current:'刚刚搬进新家',lastRoutine:'',lastMeal:0},claimedDay:'',...data};
 const save=()=>{writeFileSync(file+'.tmp',JSON.stringify(data,null,2));renameSync(file+'.tmp',file)};
 if (!data.bindingDefaultsVersion) {
   data.bindings = { ...DEFAULT_BINDINGS, ...data.bindings };
   data.bindingDefaultsVersion = 2;
   save();
 } else if (data.bindingDefaultsVersion === 1) {
   // Only replace the former factory choices. Keep cleared keys and custom clips.
   for (const key of ['mode:sofa', 'living:沙发', 'routine:lunch:2']) {
     if (data.bindings?.[key] === '睡觉第三段') data.bindings[key] = DEFAULT_BINDINGS[key];
   }
   data.bindingDefaultsVersion = 2;
   save();
 }
 let lastAutoAt=0;
 function ownerTouch(){data.auto.pauseUntil=Date.now()+180000;save()}
 function syncSleep(asleep) {
  const a = data.auto;
  a.current = asleep ? '正在睡觉' : '刚刚醒来';
  if (!asleep) {
   // 只取消睡眠动作的长等待。手动暂停、关闭开关和刚操作后的保护期照旧。
   a.nextAt = Date.now();
   a.lastRoutine = '';
   a.step = 0;
  }
  save();
 }
 // 兼容老存档，初始化只补偏好字段，不补库存和历史。
 data.tastes = Object.fromEntries(RECIPES
  .filter(r=>['like','less'].includes(data.tastes?.[r.id]))
  .map(r=>[r.id,data.tastes[r.id]]));
 function finishCooking() {
  if (!data.cooking || data.cooking.readyAt > Date.now()) return;
  const {recipe:id,source} = data.cooking;
  data.dishes[id] = (data.dishes[id] || 0) + 1;
  data.cooking = null;
  logEvent('饭做好了：'+byId(id).name, source === 'body' ? 'body' : 'page');
  save();
 }
 function currentMealAt(body) {
  return Math.max(Number(data.auto.lastMeal) || 0, Number(body?.lastMeal) || 0);
 }
 const getJournal = () => api.use('life-state')?.mealHistory?.() || {entries:[],since:0};
 function asMeal(entry) {
  let plan = api.core?.dayPlan?.(entry.at, false);
  if (!plan?.mealAt) {
   const next = api.core?.dayPlan?.(entry.at + 20*MINUTE, false);
   if (next?.mealAt > entry.at && next.mealAt <= entry.at + 20*MINUTE) plan = next;
  }
  const slot = plan?.mealAt && mealNames[plan.routine] || '加餐';
  return {slot, time:clock(entry.at), name:byId(entry.dishId)?.name || '自选餐'};
 }
 function describeMeals(entries, day) {
  return entries.filter(e=>e.at >= day && e.at < day + DAY).map(asMeal);
 }
 function diningSnapshot(now, plan) {
  const {since,entries} = getJournal();
  const today = describeMeals(entries,localDay(now));
  const varieties = new Set(entries.filter(e=>byId(e.dishId)).map(e=>e.dishId)).size;
  const recommendation = selectDish(data, entries, plan);
  return {since, recentCount:entries.length, varieties, todayCount:today.length, today:today.slice(-6),
   recommendation, shopping:recommendation ? '' : shoppingHint(data)};
 }
 function snapshot() {
  finishCooking();
  const now = Date.now(), body = api.use('life-state')?.state?.();
  const plan = api.core?.dayPlan?.(now, body?.asleep);
  const lastMeal = currentMealAt(body);
  return {ok:true, ...data, auto:{...data.auto,lastMeal,phase:plan?.label || ''}, goods:GOODS,recipes:RECIPES,
   routines:ROUTINES.map(({steps,...r})=>({...r,steps:steps.map(s=>s[3])})),now,dining:diningSnapshot(now,plan)};
 }
 function mealReport(arg) {
  const {since,entries} = getJournal();
  if (!since) return '身体记录暂时不可用。';
  if (/^(近七天|近7天)$/.test(arg)) {
   const known = new Set(entries.filter(e=>byId(e.dishId)).map(e=>e.dishId));
   const lines = ['近七天 · '+entries.length+' 次进食，'+known.size+' 种有菜名的餐点'];
   const today = localDay(Date.now());
   for (let diff=0;diff<7;diff++) {
    const day = today - diff*DAY;
    const rows = describeMeals(entries,day);
    if (!rows.length) continue;
    const names = [...new Set(rows.map(row=>row.name))];
    const text = names.slice(0,4).join('、') + (names.length > 4 ? '等' : '');
    lines.push(dayAndTime(day).slice(0,5)+'  '+rows.length+' 次  '+text);
   }
   if (!entries.length) lines.push('暂无记录');
   lines.push('从 '+dayAndTime(since)+' 开始记录，最多保留 42 次。');
   return lines.join('\n');
  }
  if (!['','今天','昨天'].includes(arg)) return '试试 /三餐、/三餐 昨天 或 /三餐 近七天。';
  const day = localDay(Date.now()) - (arg === '昨天' ? DAY : 0);
  const rows = describeMeals(entries,day);
  const lines = [(arg || '今天') + '吃了什么'];
  for (const slot of ['早餐','午餐','晚餐','加餐']) {
   const meals = rows.filter(e=>e.slot===slot);
   if (!meals.length && slot==='加餐') continue;
   const text = meals.slice(-3).map(e=>e.time+' '+e.name).join('、');
   lines.push(slot+'  '+(text || '暂无记录')+(meals.length > 3 ? '（共'+meals.length+'次）' : ''));
  }
  lines.push('从 '+dayAndTime(since)+' 开始记录，保留近七天最多 42 次。');
  return lines.join('\n');
 }
 function kitchenReport() {
  const {dining} = snapshot();
  const ready = RECIPES.filter(r=>data.dishes[r.id]>0).map(r=>r.name+'×'+data.dishes[r.id]);
  const stock = GOODS.filter(g=>data.pantry[g.id]>0).map(g=>g.name+'×'+data.pantry[g.id]);
  const next = dining.recommendation;
  return ['厨房 · '+data.coins+' 鱼币','熟食  '+(ready.join('、')||'暂时没有'),'食材  '+(stock.join('、')||'暂时没有'),
   next ? '下一餐可选 '+next.name+'（'+next.reason+'）' : dining.shopping+'不会自动购买。',
   '今日 '+dining.todayCount+' 次进食，近七天记录中有 '+dining.varieties+' 种菜。'].join('\n');
 }
 function setTaste(id,value) {
  if (!byId(id) || !['like','less','neutral'].includes(value)) throw Error('请选择已有菜品和有效的口味设置');
  if (value==='neutral') delete data.tastes[id];
  else data.tastes[id] = value;
  save();
 }
 function tasteCommand(arg) {
  const tips = '用 /口味 常吃 番茄炒蛋，也可以把常吃换成少做或随意。';
  if (arg) {
   const match = /^(常吃|少做|随意)\s*(.+)$/.exec(arg);
   const recipe = match && findRecipe(match[2]);
   if (!recipe) return tips + '\n菜谱  ' + RECIPES.map(r=>r.name).join('、');
   const value = Object.keys(tasteLabels).find(v=>tasteLabels[v] === match[1]);
   setTaste(recipe.id,value);
   return '记下了，'+recipe.name+' 设为「'+tasteLabels[value]+'」。';
  }
  const list = value=>RECIPES.filter(r=>data.tastes[r.id] === value).map(r=>r.name).join('、') || '暂无';
  return ['常吃  '+list('like'),'少做  '+list('less'),'菜谱  '+RECIPES.map(r=>r.name).join('、'),tips].join('\n');
 }
 function handle(body){
  finishCooking();const {op,id}=body||{};
  if(op==='buy'){const good=GOODS.find(g=>g.id===id);const qty=Number(body.qty??1);if(!good||!Number.isInteger(qty)||qty<1||qty>10)throw Error('请选择有效食材和 1–10 份数量');const cost=good.price*qty;if(data.coins<cost)throw Error('鱼币不够了，明天再领一份生活费吧');data.coins-=cost;data.pantry[id]=(data.pantry[id]||0)+qty;logEvent('主人买了'+qty+'份'+good.name+'放进厨房','owner');ownerTouch();}
  else if(op==='cook'){const recipe=RECIPES.find(r=>r.id===id);if(!recipe)throw Error('没有这份菜谱');if(data.cooking)throw Error('锅里还在煮，稍等一会儿');for(const [k,n] of Object.entries(recipe.ingredients))if((data.pantry[k]||0)<n)throw Error('食材不足，先去买菜吧');for(const [k,n]of Object.entries(recipe.ingredients))data.pantry[k]-=n;data.cooking={recipe:id,startedAt:Date.now(),readyAt:Date.now()+recipe.seconds*1000};setScene('idle','owner','主人和她开始做'+recipe.name,'kitchen');setAct({do:'go',room:'kitchen',clip:data.bindings['kitchen:灶台']||'碎碎念-擦桌碎碎念',text:'今天来做'+recipe.name});ownerTouch();}
  else if(op==='taste') {
   setTaste(id,body.value);
   return snapshot();
  }
  else if(op==='serve') {
   if (!api.use('life-state')?.feed) throw Error('身体模块暂时没接上，食物还在餐柜。');
   const recipe = RECIPES.find(r=>r.id===id);
   if (!recipe || !(data.dishes[id] > 0)) throw Error('这道菜还没做好');
   const clip = data.bindings['recipe:'+recipe.id] || recipe.clip;
   feedRice('owner', recipe.name, clip);
   data.dishes[id]--;
   data.auto.lastMeal = Date.now();
   setAct({do:'eat',room:'kitchen',clip,text:'吃到你做的'+recipe.name+'啦'});
   ownerTouch();
  }
  else if(op==='claim'){const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});if(data.claimedDay===today)throw Error('今天的生活费已经领过啦');data.claimedDay=today;data.coins+=40;logEvent('领取了今日 40 鱼币生活费','page');}
  else if(op==='auto'){if(typeof body.enabled==='boolean')data.auto.enabled=body.enabled;if(body.routine!==undefined){if(!['schedule',...ROUTINES.map(r=>r.id)].includes(body.routine))throw Error('没有这套生活流程');data.auto.routine=body.routine;data.auto.step=0;data.auto.lastRoutine='';}if(body.resume){data.auto.pauseUntil=0;data.auto.nextAt=Date.now();}save();}
  else if(op==='bind'){if(!Object.hasOwn(DEFAULT_BINDINGS,body.key)||typeof body.clip!=='string'||body.clip.length>80)throw Error('动作绑定格式不正确');const manifest=JSON.parse(readFileSync(join(dir,'animation-manifest.json'),'utf8'));if(body.clip&&!Object.hasOwn(manifest,body.clip)&&!LEGACY_ACTIONS.includes(body.clip))throw Error('动作不存在');if(body.clip)data.bindings[body.key]=body.clip;else delete data.bindings[body.key];}
  else if(op==='touch'){ownerTouch()}
  else throw Error('未知的小家操作');save();if(op==='auto'&&body.resume)tick();return snapshot();
 }
 function tick() {
  finishCooking();
  const now = Date.now(), a = data.auto;
  if (!a.enabled || now < a.pauseUntil || now < a.nextAt) return;
  const life = api.use('life-state'), body = life?.state?.() || {};
  // 读取身体本身可能刚同步睡醒动作，先让该动作留在小家。
  if (now - getLastCommand() < 180000) return;
  const scene = getScene();
  if (scene.by === 'owner' && scene.at > lastAutoAt && now - scene.since < 180000) return;

  const asleep = life?.isAsleep?.(now) ?? body.asleep;
  if (typeof asleep !== 'boolean') return;
  const plan = api.core?.dayPlan?.(now, asleep);
  let routine = a.routine === 'schedule' ? (plan?.routine || 'companion') : a.routine;
  if (asleep) {
   if (api.settings?.()?.followBody === false) return;
   routine = 'night';
  }
  if (routine !== a.lastRoutine) { a.step = 0; a.lastRoutine = routine; }
  const flow = ROUTINES.find(r=>r.id === routine) || ROUTINES[0];
  let [room, mode, clip, note] = flow.steps[Math.min(a.step, flow.steps.length-1)];
  // 普通流程才使用步骤绑定。身体动作、做饭、菜品优先使用各自的专门绑定。
  let binding = data.bindings['routine:'+routine+':'+a.step] || data.bindings['mode:'+mode] || clip;
  let advance = true;
  let delay = 180000 + Math.floor(Math.random()*180000);
  const lastMeal = currentMealAt(body);
  a.lastMeal = lastMeal;
  const entries = getJournal().entries;
  const shouldEat = life && wantsMeal({body,plan,now,lastMeal,entries,routine:a.routine,mode});
  if (asleep) {
   room = 'bedroom'; mode = 'sleep';
   binding = data.bindings['mode:sleep'] || '睡觉第二段';
   note = '有些累了，自己回床上休息';
   delay = Math.min(20*60000, Math.max(30000, (life?.nextWakeAt?.(now) || now+20*60000) - now));
  } else if ((body.energy ?? 100) < 15 && routine !== 'companion') {
   room = 'living'; mode = 'sofa';
   binding = data.bindings['mode:sofa'] || DEFAULT_BINDINGS['mode:sofa'];
   note = '有点累，先在沙发上休息一会儿';
  } else if (shouldEat) {
   const choice = selectDish(data,entries,plan);
   const dish = choice?.ready && byId(choice.id);
   room = 'kitchen';
   if (dish) {
    binding = data.bindings['recipe:'+dish.id] || dish.clip;
    feedRice('body', dish.name, binding);
    data.dishes[dish.id]--;
    a.lastMeal = now;
    mode = 'eat';
    note = '自己吃了一份' + dish.name;
   } else {
    mode = 'idle';
    if (!data.cooking) {
     const recipe = choice && byId(choice.id);
     if (recipe) {
      for (const [k,n] of Object.entries(recipe.ingredients)) data.pantry[k] -= n;
      data.cooking = {recipe:recipe.id,source:'body',startedAt:now,readyAt:now+recipe.seconds*1000};
     }
    }
    if (data.cooking) {
     binding = data.bindings['kitchen:灶台'] || '碎碎念-擦桌碎碎念';
     const meal = RECIPES.find(r=>r.id===data.cooking.recipe);
     note = '在厨房等' + (meal?.name || '饭菜') + '做好';
     delay = 30000;
     advance = false;
    } else {
     binding = data.bindings['kitchen:冰箱'] || '是啊，吃什么';
     note = '打开冰箱看看，等你带点食材回来';
    }
   }
  } else if (mode === 'eat') {
   mode = 'idle';
   binding = data.bindings['kitchen:灶台'] || '碎碎念-擦桌碎碎念';
   note = '收拾一下厨房';
  } else if (mode === 'sleep' && life) {
   // 晚安流程可能早于真正的入睡时间，手动唤醒后也不要重新显示睡着。
   mode = 'idle'; binding = '哈欠连天';
   note = '还醒着，在卧室歇一会儿';
  }
  setScene(mode, 'body', '自主生活：'+note, room);
  setAct({do:mode==='idle'?'go':mode,room,clip:binding,text:note});
  a.current = note;
  a.lastAt = now;
  if (advance) a.step = routine==='night' ? Math.min(a.step+1, flow.steps.length-1) : (a.step+1)%flow.steps.length;
  a.nextAt = now + delay;
  lastAutoAt = now;
  save();
 }
 api.every(30000,tick,'小家自主生活');
 const sleepClip = () => data.bindings['mode:sleep'] || '睡觉第二段';
 return {snapshot,handle,ownerTouch,tick,syncSleep,sleepClip,findRecipe,mealReport,kitchenReport,tasteCommand};
}
