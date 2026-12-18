import { topicKey } from './pauses.ts'

// 只从真实来信与当前范围内的记录提取词。日期、问法和寒暄不当成话题相似的证据。
const fillers = new RegExp(
  [
    '还记不记得|记不记得|还记得|记得|想起来|想得起来|能想起|刚才|说过|说的|提过|聊过|讲过|说好|说起|记下|约的|约好',
    '下次|上次|上回|以前|之前|刚刚|那次|那个|这个|这次|那件|那事|这件|这事|那会儿|咱俩|我们|你们|咱们|人家',
    '什么时候|怎么样|怎么|什么|哪里|哪儿|几点|几号|哪天|哪种|哪个|多少|为啥|来着|到底|放在|放哪|藏哪|藏在',
    '见面|见$|碰头|集合|完事|完了|结束|结果|后来|然后|问问|追问|提醒|问下|还要|有空|出来|再问|现在|可以|能不能',
    '还是|在哪|改到|改成|改为|不再|的是|请问|喜欢|最爱|日子|时候|位置|时间|每天|今天|明天|后天|昨晚|昨天|今晚|明早|明晚',
    '(?:这|下下?)?(?:周|星期)[一二三四五六日天]|凌晨|早上|上午|中午|下午|傍晚|晚上',
    '[一二两三四五六七八九十零\\d]+点(?:半|[一三]刻|[一二三四五六七八九十零\\d]+分)?|\\d{1,2}[:：]\\d\\d|[你的了我在吗嘛呀吧呢啊啥没]',
  ].join('|'),
  'gu',
)

/** 问「南门约的几点」，提取「南门」。问「还记得吗」，没有主题则按常规查阅。 */
export function terms(text: string): string[] {
  const parts = text.slice(0, 256).normalize('NFKC').toLowerCase().replace(fillers, ' ')
  const keys = new Set<string>()
  for (const word of parts.match(/[\p{Script=Han}]{2,}|[a-z][a-z0-9+.-]{1,}/gu) ?? []) {
    if (/^[a-z]/u.test(word)) {
      keys.add(word)
      continue
    }
    for (let i = 0; i + 1 < word.length; i++) keys.add(word.slice(i, i + 2))
  }
  return [...keys]
}

export function overlaps(keys: readonly string[], text: string) {
  if (!keys.length) return false
  const key = topicKey(text)
  return keys.some((k) => key.includes(k))
}

export function asksAboutPast(body: string) {
  if (!body || body.length > 256) return false
  const personal =
    /(?:我|咱|上次|上回|之前|那天|那会儿|平时|平常|通常|习惯|说好|约好|周[一二三四五六日天])/u.test(body)
  const question = /(?:谁|几点|几分|几号|几岁|几星|几个|什么|多少|啥|哪|多大|多长|多久|多远|多重|多高|多贵)/u.test(
    body,
  )
  if (personal && (question || (habit.test(body) && /吗|不[？?。]*$/u.test(body)))) return true
  return /(?:记不记得|还记得|有印象吗|(?:上次|上回|之前).{0,20}(?:几|来着|还是)|约[的好]?.{0,10}几点|几点.{0,8}(?:见|来着|碰头)|之前.{0,10}(?:说过|说的|约的)|来着(?:啊|呀|呢)?[?？。!！]*$)/u.test(
    body,
  )
}

// 模型已主动调用回忆时，问句即使不含「我」「以前」也要按题查阅。
// 自动提醒依然只认 asksAboutPast，避免普通提问也打扰对话。
export function isLookupQuestion(body: string) {
  return (
    asksAboutPast(body) ||
    /(?:谁|什么(?!意思)|哪|啥(?!意思)|几[点时号岁分个天月年次里张本位件]|多少|多长|多大|多久|何时|怎么(?!样)|怎样)/u.test(
      body,
    )
  )
}

export function asksToEdit(body: string, item: { text: string; id?: string }) {
  if (!body || body.length > 200) return false
  // 「改完 bug 了」不是修改约定。改动用户直接留下的事实，至少要点到原条目、主题或编号。
  if (!(item.id && body.split(/[^A-Za-z0-9]+/u).includes(item.id)) && !overlaps(terms(item.text), body))
    return false
  return (
    !/[“”"'‘’「」『』<>【】\r\n?？]|(?:如果|假如|要是|没说|没想|不是让|不希望|不合适|不行|不会|(?:别|不要|不用|没让|不想|不打算|不准备|无须|禁止|不)(?:再|给我|帮我|你)?(?:改|取消|调整|变|挪|动|换|碰|结束|修|更新)|转述|他说|她说|假设|建议|开玩笑)/u.test(
      body,
    ) &&
    /(?:改|挪|变|换|纠正|更正|更新|说错|记错|不是|不去|不约|取消|作废|结束|完成|搞定|不用|别再|以后|今后|记住|修订|另约|推迟|提前)/u.test(
      body,
    )
  )
}

// 下列条件只用于只读回忆。宽泛的口味、时间等问法绝不能作为修改、解除暂停的凭据。
const sweetness =
  /(?:无|不加|不放|不要|少|微|半|多|全|正常|低|零|红|白|加|放|[\d一二三四五六七八九十]分?)糖|甜度|微甜|不甜/u
const flavor = /口味|味道|原味|清淡|重口|酸味|咸|鲜味|辣|甜味|苦味/u
const beverage = /喝|茶|咖啡|牛奶|可乐|汽水|果汁|饮料|豆浆|拿铁|美式|苏打水/u
const dayWord = /(?:这|下下?|上上?)?周[一二三四五六日]|今天|明天|昨天|后天|前天/u
const colour = /[红橙黄绿青蓝紫白黑粉灰棕褐金银]色/u
const habit = /平(?:时|常|日)|一般|通常|习惯|一向|经常|每次|一直|总是/u
const exception = /破例|只这次|临时|偶尔|这次|这回|今天|昨天|这杯|这份/u

// 问一个具体属性时，只有实体撞词远远不够。证据是相关描述，不凭空计算或补充数值。
const attributes: [RegExp, RegExp][] = [
  [/甜度|(?:几分|多少|什么|加不加|加多少|要不要|加|放)糖/u, sweetness],
  [/辣度|多辣|几分辣/u, /辣/u],
  [/几点|几时/u, /[\d一二两三四五六七八九十零]点|\d[:：]\d/u],
  [
    /多长时间|多久|时长|几小时|多少分钟/u,
    /时长|一刻钟|半小时|[\d一二两三四五六七八九十零半](?:个?小时|分钟|秒钟?|天|周|个月|年)|点.{0,5}(?:到|至).{0,5}点/u,
  ],
  [/几岁|年龄|多大年纪/u, /[\d一二两三四五六七八九十零]岁|年龄|出生/u],
  [
    /多少钱|价格|价钱|预算|花费|费用|售价|多贵/u,
    /[¥￥$]|[\d一二两三四五六七八九十百千万][块元]|预算|价格|价钱|花费|费用|售价/u,
  ],
  [/几星|评分|打了几分/u, /评分|打分|[\d一二三四五六七八九十][星分]/u],
  [/什么颜色|哪种颜色|什么色/u, /色|红|橙|黄|绿|青|蓝|紫|白|黑|粉|灰|棕|褐/u],
  [/名字|叫(?:啥|什么)|外号|昵称|姓(?:啥|什么)/u, /名|叫|姓|称呼|是|老师|先生|女士|店|馆|旅舍|客栈/u],
]

function searchText(s: string) {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/星期|礼拜/gu, '周')
    .replace(/周天/gu, '周日')
}

// 问句中的动词可辅助区分同一地点或同一个人关联的几件事。虚词和量词不计分。
function anchors(question: string) {
  const focus = question
    .replace(/^[^，,。！？]{1,10}(?:了|啊|呢|啦|诶)[，,](?=.{0,5}(?:我|咱))/u, '')
    .replace(/(?:搁|藏|丢|找|放|收|落|存|摆|停|扔|发|传)(?=哪|在[哪什])/gu, ' ')
    .replace(/(?:这|那|哪)(?:一)?[份杯把张件家位款种条本碗台天次个只场盒支颗部辆]/gu, ' ')
    .replace(
      /还记不记得|还记得|有印象|那会儿|多长时间|多久|名字|外号|昵称|姓啥|头回|第一回|最后|说好|该选|要用|会加|之前|上次|上回|我家|我们|咱们|咱俩|大伙儿|平时|平常|一般|通常|习惯|经常|一向|每次|一直|地点|地方|出发|多大|多少(?:钱)?|怎么|几分糖|什么糖|加糖|放糖|甜度|口味|味道|辣度|多辣|什么颜色|几岁|颜色/gu,
      ' ',
    )
    .replace(fillers, ' ')
    .replace(
      /[我你咱谁哪啥么啊哦嗯呀哇吧啦嘛吗呢不几是得与和跟给从有要想还该能个再说叫去把了着这那过让到]/gu,
      ' ',
    )
    .replace(/([\p{Script=Han}])\1/gu, '$1')
  return [...new Set(focus.match(/[\p{Script=Han}]+|[a-z][a-z0-9+.-]+|\d+/gu) ?? [])]
}

// 短词可以被修饰语隔开，例如「黑伞」也能找到「黑色折叠伞」。连续的原词优先。
function strength(word: string, text: string) {
  if (!/^\p{Script=Han}/u.test(word)) return text.includes(word) ? 4 : 0
  if (word.length === 1) return text.includes(word) ? 1 : 0
  let letters = 0,
    pairs = 0
  for (let i = 0; i < word.length; i++) {
    if (text.includes(word[i])) letters++
    if (i && text.includes(word.slice(i - 1, i + 1))) pairs++
  }
  if (word.length >= 4 && letters * 2 <= word.length) return 0
  return letters + 3 * pairs
}

// 「约好干什么」没有可检索的主题词。只在当前可见范围有一件明确的共同约定时才回忆。
// 人名、日期和地点等限定词交给下面的正常检索，不能仅凭「约好」换成另一条。
const planQuestion =
  /^(?:你还记得|还记得|记得)?(?:之前|上次|上回)?(?:咱俩|我们俩?|咱们|我俩|我和你|你和我)(?:之前|上次|上回)?(?:约好|说好|约定|约的)(?:了|的)?(?:要|一起|去)*(?:干|做)?(?:什么|啥)(?:事|来着|了|啊|呀|呢|吗)*$/u
function sharedPlan(text: string) {
  const key = topicKey(text)
  if (
    /取消|作废|算了|改天再|没约好|还没定|不去|不约|不算|他们|她们|别人|和他|和她|跟他|跟她|[?？]/u.test(text)
  )
    return false
  return /^(?:请?记住|记一下)?(?:我们俩?|咱们|咱俩|我俩|我和你|你和我)?(?:约好|说好|约定)(?:了)?(?:下次|一起|去|我们|咱们|周[一二三四五六日]|明天|后天).+/u.test(
    key,
  )
}

/** 对所有可见的经历和待续话题统一筛选。同分沿用原次序，最后再应用每类的条数上限。 */
export function relevant<T extends { text: string }>(rows: T[], body: string, query = ''): T[] {
  if (query) return rows.filter((row) => topicKey(row.text).includes(query))
  if (!isLookupQuestion(body) || !rows.length) return rows
  const question = searchText(body.slice(0, 256))
  if (planQuestion.test(topicKey(question))) {
    const plans = rows.filter((row) => sharedPlan(row.text))
    return new Set(plans.map((row) => topicKey(row.text))).size === 1 ? plans : []
  }
  const day = dayWord.exec(question)?.[0]
  const color = colour.exec(question)?.[0]
  const general = habit.test(question) && !day
  const required = attributes.filter(([ask]) => ask.test(question)).map(([, value]) => value)
  // 「以前的事」是泛问。仅忽略独立的泛称，保留「故事」「心事」等具体词。
  const words = anchors(question).filter((word) => !/^(?:事|事情|往事|那些事|旧事|以前的事)$/u.test(word))
  const drinking = /喝(?:什么|啥|的)|那杯/u.test(question)
  const tasting = /口味|味道/u.test(question)
  if (!words.length && !day && !color && !required.length && !drinking && !tasting && !general)
    return asksAboutPast(body) ? rows : []
  let best = -1
  const result: T[] = []
  for (const row of rows) {
    const text = searchText(row.text)
    if (day && dayWord.exec(text)?.[0] !== day) continue
    if (color && !text.includes(color)) continue
    if (general && exception.test(text) && !habit.test(text)) continue
    if (required.some((attribute) => !attribute.test(text))) continue
    if (tasting && !sweetness.test(text) && !flavor.test(text)) continue
    if (drinking && !beverage.test(text)) continue
    const key = topicKey(text)
    const scores = words.map((w) => strength(w, key))
    // 至少有一个连续长词时，另一段两字短语可以只出现半个词（「证件」与「身份证」）。
    // 完全没有证据的主体不退回宽泛关键词。
    const strong = scores.some((score) => score >= 8)
    if (
      words.some(
        (word, i) =>
          word.length >= 2 && scores[i] < (strong && word.length === 2 ? 1 : Math.min(4, word.length)),
      )
    )
      continue
    const overlap = scores.reduce((sum, score) => sum + score, 0)
    if (words.length && !overlap && !tasting && !drinking) continue
    const score = overlap + Number(general && habit.test(text))
    if (score < best) continue
    if (score > best) result.length = 0
    best = score
    result.push(row)
  }
  return result
}

export function isPastRelativeDate(text: string, reference: string, today: string) {
  const day = /今天|今晚|明天|明早|明晚|后天/u.exec(text)?.[0]
  if (!day) return false
  const offset = day.startsWith('今') ? 0 : day.startsWith('明') ? 1 : 2
  return Date.parse(reference) + offset * 86_400_000 < Date.parse(today)
}

export function hasDate(text: string) {
  return /(?:今天|明天|后天|明早|明晚|今晚|(?:周|星期)[一二三四五六日天])/u.test(text)
}
