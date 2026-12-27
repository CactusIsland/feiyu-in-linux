// Synthetic corpus and gold labels. No imports from the system under test.
// 固定北京时间，日期区间采用前闭后开。日期与答案由用例逐条指定，不使用被测解析器推算。
export const stamp = value => {
  const ms = Date.parse(value.replace(' ', 'T') + '+08:00')
  if (!Number.isFinite(ms)) throw Error('Bad fixture date ' + value)
  return ms
}
export const now = stamp('2026-12-28 12:00:00') // Monday
const january = stamp('2027-01-04 12:00:00')
const leap = stamp('2024-03-01 12:00:00')
const mine = 'private:31'
const guest = 'private:32'
const red = 'group:41'
const blue = 'group:42'
const direct = (user, level='normal') => ({ level, chat:{ kind:'private', chatId:'private:'+user, userId:user } })
const team = (group, level='normal') => ({ level, chat:{ kind:'group', chatId:'group:'+group, groupId:group } })
export const contexts = {
  owner: direct('31','full'), guest:direct('32'), red:team('41'), blue:team('42'),
  guestElevated:direct('32','full'), redElevated:team('41','full'),
  absent:null,
  town:{level:'normal',chat:{kind:'system',chatId:'system:town-notify'}},
}
export const documents = []
function doc(docKey, datetime, text, options={}) {
  documents.push({
    docKey, at:stamp(datetime), text, chatId:mine, ownerOnly:true,
    publicOk:false, embedOk:0, kind:'archive', importance:0.5,
    ...options,
  })
}
// A single noun occurs on both sides of local midnight. None of the texts contains its own date.
doc('lamp0','2026-12-26 23:59:59.999','灯塔底部放了石阶')
doc('lamp1','2026-12-27 00:00:00','灯塔窗框刷成青色')
doc('lamp2','2026-12-27 23:59:59.999','灯塔屋顶换了铜片')
doc('lamp3','2026-12-28 00:00:00','灯塔旁边铺好枕木')

doc('bell0','2026-12-20 23:59:59','风铃挂在旧门廊')
doc('bell1','2026-12-21 00:00:00','风铃配了一根麻绳')
doc('bell2','2026-12-25 16:00:00','风铃收进纸袋')
doc('bell3','2026-12-26 08:00:00','风铃多加一片薄木')
doc('bell4','2026-12-27 17:00:00','风铃打包送给邻居')
doc('bell5','2026-12-28 00:00:00','风铃装在北窗')

doc('cup0','2026-10-31 23:59:59.999','陶杯刻着五瓣花')
doc('cup1','2026-11-01 00:00:00','陶杯坯料改用白泥')
doc('cup2','2026-11-30 23:59:59.999','陶杯涂了透明釉')
doc('cup3','2026-12-01 00:00:00','陶杯配上藤垫')
doc('cup4','2026-12-24 14:00:00','陶杯把手定成圆形')

doc('kite0','2026-12-27 20:00:00','风筝画了一条小鱼')
doc('kite1','2026-12-28 00:00:00','风筝配了竹骨架')
doc('kite2','2026-12-31 23:59:59.999','风筝的尾巴剪短了')
doc('kite3','2027-01-01 00:00:00','风筝改成了菱形')
doc('kite4','2027-01-03 23:59:59.999','风筝收在车库')
doc('kite5','2027-01-04 00:00:00','风筝装进布袋')

doc('cut0','2024-02-28 23:59:59','剪纸图样是石榴')
doc('cut1','2024-02-29 10:30:00','剪纸图样换成喜鹊')
doc('cut2','2024-03-01 00:00:00','剪纸贴上窗户')

doc('plant0','2026-12-14 10:00:00','盆栽刚从花店带回来')
doc('plant1','2026-12-21 10:00:00','盆栽移到阳台')
doc('plant2','2026-12-25 09:00:00','盆栽换了浅口盆')
doc('plant3','2026-12-26 17:30:00','盆栽需要多晒太阳')
doc('plant4','2026-12-27 17:30:00','盆栽长出两片叶子')
doc('plant5','2026-12-28 11:00:00','盆栽需要浇水')

doc('blueprint','2026-12-27 16:40:00','拼图盒放在第二层抽屉',{kind:'fact'})
doc('petal','2026-12-23 19:00:00','乌龙茶配一碟桂花糕',{kind:'hot'})
doc('postcard','2026-12-27 10:20:00','邮票选了云朵图案',{kind:'cold'})
doc('paper','2026-11-18 11:00:00','压花标本用无酸纸保存',{kind:'scholar'})
doc('show','2026-12-24 09:20:00','沙画表演从落日开始',{kind:'bili'})
doc('picture','2026-10-16 13:00:00','望远镜边上有一颗松果',{kind:'vision'})
doc('diary','2026-12-27 10:05:00','游乐园的旋转木马排队很长',{kind:'diary'})
doc('porcelain','2026-12-26 16:00:00','青花瓷碗放在玻璃柜里')
doc('badge','2026-12-21 20:00:00','徽章别在帆布包上')

doc('ship0','2026-12-27 08:10:00','木船长度定为三十厘米',{kind:'fact'})
doc('ship1','2026-12-27 10:05:00','木船涂层用桐油',{kind:'hot'})
doc('ship2','2026-12-27 11:50:00','木船的船帆从白布裁出',{kind:'cold'})
doc('ship3','2026-12-25 17:00:00','木船的甲板需要打磨',{kind:'archive'})
const intro = '本次手工工坊里关于微缩车站的设计讨论纪要在这里按不同小组进行分类登记，最后确定'
doc('station0','2026-12-26 10:15:00',intro+'月台铺灰砖')
doc('station1','2026-12-26 11:30:00',intro+'顶棚用木板')
doc('fern0','2026-12-27 09:00:00','蕨类放在书桌右边。',{kind:'hot'})
doc('fern1','2026-12-27 09:01:00','蕨类，放在书桌右边！',{kind:'archive'})

// Synthetic access labels only. full is valid for the actual owner in a private chat.
doc('cookie-red','2026-12-27 16:13:00','饼干分给红队',{chatId:red,ownerOnly:false})
doc('cookie-blue','2026-12-27 16:14:00','饼干分给蓝队',{chatId:blue,ownerOnly:false})
doc('cookie-me','2026-12-27 16:15:00','饼干装进私人的小铁盒')
doc('cookie-guest','2026-12-27 16:16:00','饼干选了葡萄口味',{chatId:guest,ownerOnly:false})
doc('private-code','2026-12-27 16:17:00','罗盘暗格装着彩砂',{kind:'fact'})
doc('red-hidden','2026-12-27 16:18:00','琥珀用棉布包住',{chatId:red,ownerOnly:true,kind:'hot'})
doc('poster','2026-12-27 16:19:00','海报已经公开展示',{chatId:red,ownerOnly:false,publicOk:true,kind:'hot'})
doc('red-agenda','2026-12-27 16:20:00','合唱排练在音乐教室',{chatId:red,ownerOnly:false})
doc('blue-agenda','2026-12-28 09:30:00','合唱排练改在操场',{chatId:blue,ownerOnly:false})

export const cases=[]
function add(section, id, query, answers, options={}) {
  const set = answers ? answers.split(' ') : []
  cases.push({ section, id, query, expected:set, context:'owner', source:'chat', now, ...options })
}
// Exact expected days are specified separately from each retrieval query.
const period=(start,end)=>[stamp(start+' 00:00:00'),stamp(end+' 00:00:00')]
const date=(day,after)=>({window:period(day,after)})
const yesterday=date('2026-12-27','2026-12-28')
const before=date('2026-12-26','2026-12-27')
const today=date('2026-12-28','2026-12-29')
add('日界','D01','昨天 灯塔','lamp1 lamp2',yesterday)
add('日界','D02','今天 灯塔','lamp3',today)
add('日界','D03','前天 灯塔','lamp0',before)
add('日界','D04','2026-12-27 灯塔','lamp1 lamp2',yesterday)
add('日界','D05','2026年12月26日的灯塔','lamp0',before)
add('日界','D06','12月27日 灯塔','lamp1 lamp2',yesterday)
add('日界','D07','12月28号，灯塔','lamp3',today)
add('日界','D08','2026/12/27 灯塔','lamp1 lamp2',yesterday)
add('日界','D09','灯塔 昨天','lamp1 lamp2',yesterday)
const lastWeek=date('2026-12-21','2026-12-28')
const weekend=date('2026-12-26','2026-12-28')
add('周与周末','W01','上周 风铃','bell1 bell2 bell3 bell4',lastWeek)
add('周与周末','W02','上星期风铃','bell1 bell2 bell3 bell4',lastWeek)
add('周与周末','W03','上周末 风铃','bell3 bell4',weekend)
add('周与周末','W04','上个周末的风铃','bell3 bell4',weekend)
add('周与周末','W05','上周一 风铃','bell1',date('2026-12-21','2026-12-22'))
add('周与周末','W06','上周五 风铃','bell2',date('2026-12-25','2026-12-26'))
add('周与周末','W07','上周日的风铃','bell4',yesterday)
add('周与周末','W08','本周 风铃','bell5',date('2026-12-28','2027-01-04'))
add('周与周末','W09','这周的风铃','bell5',date('2026-12-28','2027-01-04'))
add('周与周末','W10','上周 风筝','kite1 kite2 kite3 kite4',{...date('2026-12-28','2027-01-04'),now:january})
const november=date('2026-11-01','2026-12-01')
const december=date('2026-12-01','2027-01-01')
add('月份与跨年','M01','上个月 陶杯','cup1 cup2',november)
add('月份与跨年','M02','上月陶杯','cup1 cup2',november)
add('月份与跨年','M03','本月 陶杯','cup3 cup4',december)
add('月份与跨年','M04','这个月 陶杯','cup3 cup4',december)
add('月份与跨年','M05','11月 陶杯','cup1 cup2',november)
add('月份与跨年','M06','上个月 风筝','kite0 kite1 kite2',{...december,now:january})
add('月份与跨年','M07','2026年12月31日 风筝','kite2',{...date('2026-12-31','2027-01-01'),now:january})
add('月份与跨年','M08','昨天 剪纸','cut1',{...date('2024-02-29','2024-03-01'),now:leap})
add('月份与跨年','M09','2024-02-29 剪纸','cut1',date('2024-02-29','2024-03-01'))
add('月份与跨年','M10','上个月 剪纸','cut0 cut1',{...date('2024-02-01','2024-03-01'),now:leap})
add('相对时间','R01','三天前 盆栽','plant2',date('2026-12-25','2026-12-26'))
add('相对时间','R02','3天前的盆栽','plant2',date('2026-12-25','2026-12-26'))
add('相对时间','R03','7天前 盆栽','plant1',date('2026-12-21','2026-12-22'))
add('相对时间','R04','十四天前 盆栽','plant0',date('2026-12-14','2026-12-15'))
add('相对时间','R05','近三天的盆栽','plant3 plant4 plant5',date('2026-12-26','2026-12-29'))
add('相对时间','R06','最近3天 盆栽','plant3 plant4 plant5',date('2026-12-26','2026-12-29'))
add('相对时间','R07','大前天 盆栽','plant2',date('2026-12-25','2026-12-26'))
add('相对时间','R08','两天前 盆栽','plant3',before)
add('多条证据','E01','木船','ship0 ship1 ship2',{source:'memory'})
add('多条证据','E02','木船','ship0 ship1 ship2 ship3',{source:'all'})
add('多条证据','E03','昨天 木船','ship0 ship1 ship2',{...yesterday,source:'all'})
add('多条证据','E04','微缩车站','station0 station1')
add('多条证据','E05','蕨类','fern',{source:'all',equiv:{fern0:'fern',fern1:'fern'},noRepeats:true})
add('多条证据','E06','饼干','cookie-red cookie-blue cookie-me cookie-guest')
add('无结果','N01','昨天 青花瓷','',yesterday)
add('无结果','N02','前天 徽章','',before)
add('无结果','N03','2026-02-29 剪纸','')
add('无结果','N04','紫晶洞','',{source:'all'})
add('无结果','N05','乌龙茶','',{source:'diary'})
add('无结果','N06','上个月 木船','',{...november,source:'memory'})
add('无结果','N07','昨天','',yesterday)
add('无结果','N08','   ','',{source:'all'})
add('会话隔离','S01','饼干','cookie-red',{context:'red'})
add('会话隔离','S02','饼干','cookie-blue',{context:'blue'})
add('会话隔离','S03','饼干','cookie-guest',{context:'guest'})
add('会话隔离','S04','罗盘','',{context:'red',source:'memory'})
add('会话隔离','S05','琥珀','',{context:'red',source:'memory'})
add('会话隔离','S06','海报','poster',{context:'blue',source:'memory'})
add('会话隔离','S07','罗盘','',{context:'absent',source:'memory'})
add('会话隔离','S08','罗盘','',{context:'town',source:'memory'})
add('会话隔离','S09','罗盘','',{context:'guestElevated',source:'memory'})
add('会话隔离','S10','罗盘','',{context:'redElevated',source:'memory'})
add('会话隔离','S11','昨天 合唱','',{...yesterday,context:'blue'})
add('会话隔离','S12','昨天 合唱','red-agenda',{...yesterday,context:'red'})
add('口语','C01','你还记得我说过拼图盒放在哪儿吗？','blueprint',{source:'memory'})
add('口语','C02','咱们之前提过乌龙茶吗？','petal',{source:'memory'})
add('口语','C03','帮我翻翻，昨天那个邮票什么图案来着？','postcard',{...yesterday,source:'memory'})
add('口语','C04','嘿，昨天我们聊过的灯塔怎么样啦？','lamp1 lamp2',yesterday)
add('口语','C05','上个星期的风铃，你还有印象吗？','bell1 bell2 bell3 bell4',lastWeek)
add('口语','C06','还记得上个月那件事吗，就是陶杯啊','cup1 cup2',november)
add('口语','C07','我记得你说过徽章，有没有这回事？','badge')
add('口语','C08','前天咱俩说的那个青花瓷，能帮我找找吗','porcelain',before)
add('普通检索','P01','拼图盒','blueprint',{source:'memory'})
add('普通检索','P02','邮票','postcard',{source:'all'})
add('普通检索','P03','压花','paper',{source:'paper'})
add('普通检索','P04','沙画','show',{source:'bili'})
add('普通检索','P05','望远镜','picture',{source:'vision'})
add('普通检索','P06','旋转木马','diary',{source:'diary'})
add('普通检索','P07','徽章','badge')
add('普通检索','P08','木船','ship3')
