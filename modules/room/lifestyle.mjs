// Small persistent simulation: no model calls, no extra process, one 30-second timer.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export const GOODS = [
 {id:'rice',name:'大米',icon:'🌾',price:3}, {id:'egg',name:'鸡蛋',icon:'🥚',price:4},
 {id:'tomato',name:'番茄',icon:'🍅',price:3}, {id:'greens',name:'青菜',icon:'🥬',price:2},
 {id:'fish',name:'鲜鱼',icon:'🐟',price:8}, {id:'milk',name:'牛奶',icon:'🥛',price:5}
];
export const RECIPES=[
 {id:'rice',name:'香喷喷白米饭',icon:'🍚',ingredients:{rice:1},seconds:12,clip:'吃白饭'},
 {id:'eggRice',name:'黄金蛋炒饭',icon:'🍳',ingredients:{rice:1,egg:1},seconds:20,clip:'吃午餐'},
 {id:'tomatoEgg',name:'番茄炒蛋',icon:'🍅',ingredients:{tomato:2,egg:1},seconds:18,clip:'吃晚餐'},
 {id:'fishSoup',name:'鲜鱼蔬菜汤',icon:'🍲',ingredients:{fish:1,greens:1},seconds:25,clip:'涮火锅'},
 {id:'breakfast',name:'元气早餐',icon:'🥛',ingredients:{egg:1,milk:1},seconds:15,clip:'吃早餐'}
];
export const ROUTINES=[
 {id:'morning',name:'元气早晨',hours:'09:00–10:00',steps:[['bath','idle','晨间刷牙','起床后先去洗漱'],['kitchen','idle','碎碎念-擦桌碎碎念','收拾一下厨房'],['kitchen','eat','吃早餐','慢慢吃早餐'],['balcony','balcony','超大伸懒腰','去阳台伸个懒腰']]},
 {id:'focus',name:'专注的一天',hours:'10:00–12:00 / 14:00–18:00',steps:[['study','work','写代码','坐到电脑前写代码'],['study','work','工作状态-思考冒泡','遇到问题，想一想'],['study','work','轻快记录','把灵感记在本子上'],['balcony','balcony','东张西望','工作一阵，出来透透气']]},
 {id:'lunch',name:'下厨与午休',hours:'12:00–14:00',steps:[['kitchen','idle','碎碎念-擦桌碎碎念','准备午饭'],['kitchen','eat','吃午餐','午饭时间到了'],['living','sofa','睡觉第三段','午后在沙发上歇一会儿']]},
 {id:'leisure',name:'自由的傍晚',hours:'18:00–22:30',steps:[['balcony','balcony','凭空生花','照顾阳台上的花'],['living','idle','可爱宅舞','在客厅跳一小段舞'],['kitchen','eat','吃晚餐','吃一顿热乎乎的晚饭'],['living','idle','撸猫','和小猫玩一会儿'],['study','work','原地专心玩魔方','给自己找点乐子']]},
 {id:'night',name:'晚安仪式',hours:'22:30–09:00',steps:[['bath','bath','悠闲哼歌','洗个舒服的热水澡'],['bedroom','idle','哈欠连天','睡前伸伸懒腰'],['bedroom','sleep','睡觉第二段','关灯，钻进被窝睡觉']]},
 {id:'companion',name:'一起玩吧',hours:'陪玩时',steps:[['living','idle','女仆屈膝礼仪','欢迎你来陪她'],['living','idle','三球抛接','给你表演抛接小球'],['living','idle','下五子棋','摆好棋盘等你一起玩'],['balcony','balcony','鲸鱼吐泡泡特效','和你一起看阳台上的小泡泡']]}
];

export const LEGACY_ACTIONS=['睡觉第二段','睡觉第三段','认真工作','工作思考','工作摸鱼','开始工作','工作被打扰','长时间工作看表','工作结束','迷糊犯困','吃小鱼干','吃盒饭'];
export const DEFAULT_BINDINGS={
 'event:pat':'点击回应-开心跃动','event:drag':'被鼠标拖拽悬空反馈','event:walk':'螃蟹走路',
 'mode:idle':'待机呼吸休闲','mode:sleep':'睡觉第二段','mode:work':'写代码','mode:eat':'吃白饭',
 'mode:sofa':'睡觉第三段','mode:bath':'悠闲哼歌','mode:balcony':'东张西望',
 'hall:鞋柜':'女仆屈膝礼仪','hall:门口':'点击回应-元气挥手',
 'bedroom:床':'睡觉第二段','bedroom:衣柜':'整体换装试色',
 'study:电脑桌':'写代码','study:书架':'轻快记录',
 'living:沙发':'睡觉第三段','living:茶几':'原地专心玩魔方','living:电视':'摇扇纳凉',
 'kitchen:餐桌':'吃午餐','kitchen:灶台':'碎碎念-擦桌碎碎念','kitchen:冰箱':'是啊，吃什么',
 'bath:浴缸':'悠闲哼歌','bath:洗衣机':'工作状态-忙碌点按',
 'balcony:小圆桌':'悠闲哼歌','balcony:花架':'凭空生花',
 ...Object.fromEntries(ROUTINES.flatMap(r=>r.steps.map((s,i)=>['routine:'+r.id+':'+i,s[2]]))),
 ...Object.fromEntries(RECIPES.map(r=>['recipe:'+r.id,r.clip]))
};

export function createLifestyle({api,dir,getScene,setScene,setAct,feedRice,logEvent,getLastCommand}) {
 const file=join(dir,'home-life.json');let data;
 try{data=JSON.parse(readFileSync(file,'utf8'))}catch{}
 data={version:1,coins:120,pantry:{rice:4,egg:2,tomato:2,greens:2,fish:1,milk:1},dishes:{},cooking:null,bindings:{},auto:{enabled:true,routine:'schedule',step:0,nextAt:Date.now()+120000,pauseUntil:0,current:'刚刚搬进新家',lastRoutine:'',lastMeal:0},claimedDay:'',...data};
 const save=()=>{writeFileSync(file+'.tmp',JSON.stringify(data,null,2));renameSync(file+'.tmp',file)};
 if(data.bindingDefaultsVersion!==1){data.bindings={...DEFAULT_BINDINGS,...data.bindings};data.bindingDefaultsVersion=1;save()}
 let lastAutoAt=0;
 function ownerTouch(){data.auto.pauseUntil=Date.now()+180000;save()}
 function finishCooking(){if(data.cooking&&data.cooking.readyAt<=Date.now()){const id=data.cooking.recipe;data.dishes[id]=(data.dishes[id]||0)+1;data.cooking=null;logEvent('饭做好了：'+RECIPES.find(r=>r.id===id).name,'page');save()}}
 function currentMealAt(body) {
  return Math.max(Number(data.auto.lastMeal) || 0, Number(body?.lastMeal) || 0);
 }
 function snapshot() {
  finishCooking();
  const lastMeal = currentMealAt(api.use('life-state')?.state?.());
  return {ok:true, ...data, auto:{...data.auto,lastMeal,phase:api.core?.dayPlan?.(Date.now(),api.use('life-state')?.state?.()?.asleep)?.label || ''}, goods:GOODS,recipes:RECIPES,
   routines:ROUTINES.map(({steps,...r})=>({...r,steps:steps.map(s=>s[3])})),now:Date.now()};
 }
 function handle(body){
  finishCooking();const {op,id}=body||{};
  if(op==='buy'){const good=GOODS.find(g=>g.id===id);const qty=Number(body.qty??1);if(!good||!Number.isInteger(qty)||qty<1||qty>10)throw Error('请选择有效食材和 1–10 份数量');const cost=good.price*qty;if(data.coins<cost)throw Error('鱼币不够了，明天再领一份生活费吧');data.coins-=cost;data.pantry[id]=(data.pantry[id]||0)+qty;logEvent('主人买了'+qty+'份'+good.name+'放进厨房','owner');ownerTouch();}
  else if(op==='cook'){const recipe=RECIPES.find(r=>r.id===id);if(!recipe)throw Error('没有这份菜谱');if(data.cooking)throw Error('锅里还在煮，稍等一会儿');for(const [k,n] of Object.entries(recipe.ingredients))if((data.pantry[k]||0)<n)throw Error('食材不足，先去买菜吧');for(const [k,n]of Object.entries(recipe.ingredients))data.pantry[k]-=n;data.cooking={recipe:id,startedAt:Date.now(),readyAt:Date.now()+recipe.seconds*1000};setScene('idle','owner','主人和她开始做'+recipe.name,'kitchen');setAct({do:'go',room:'kitchen',clip:data.bindings['kitchen:灶台']||'碎碎念-擦桌碎碎念',text:'今天来做'+recipe.name});ownerTouch();}
  else if(op==='serve') {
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
  if (!a.enabled || now < a.pauseUntil || now < a.nextAt || now - getLastCommand() < 180000) return;
  const life = api.use('life-state'), body = life?.state?.() || {};
  const scene = getScene();
  if (scene.by === 'owner' && scene.at > lastAutoAt && now - scene.since < 180000) return;

  const asleep = life?.isAsleep?.(now) ?? body.asleep;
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
  const canEat = now - lastMeal > 20 * 60000;
  // A scene loops every few minutes. A single meal must not consume the pantry once per loop.
  // An owner meal or a real hunger-triggered meal near the same mealtime also counts.
  const plannedMeal = mode === 'eat' && (a.routine !== 'schedule' ||
    (plan?.mealAt && lastMeal < plan.mealAt - 20*60000 && (body.hunger ?? 0) >= 25));
  if (asleep) {
   room = 'bedroom'; mode = 'sleep';
   binding = data.bindings['mode:sleep'] || '睡觉第二段';
   note = '有些累了，自己回床上休息';
   delay = Math.min(20*60000, Math.max(30000, (life?.nextWakeAt?.(now) || now+20*60000) - now));
  } else if ((body.energy ?? 100) < 15 && routine !== 'companion') {
   room = 'living'; mode = 'sofa';
   binding = data.bindings['mode:sofa'] || '睡觉第三段';
   note = '有点累，先在沙发上休息一会儿';
  } else if (canEat && ((body.hunger ?? 0) > 65 || plannedMeal)) {
   const dish = RECIPES.find(r=>data.dishes[r.id] > 0);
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
     // 保持优先煮饭；没有米时再挑库存能做的其他菜品，不自动购买。
     const recipe = RECIPES.find(r=>Object.entries(r.ingredients).every(([k,n])=>(data.pantry[k]||0) >= n));
     if (recipe) {
      for (const [k,n] of Object.entries(recipe.ingredients)) data.pantry[k] -= n;
      data.cooking = {recipe:recipe.id,startedAt:now,readyAt:now+recipe.seconds*1000};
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
 return {snapshot,handle,ownerTouch,tick,sleepClip};
}
