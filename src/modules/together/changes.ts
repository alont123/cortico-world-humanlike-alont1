/** 只识别直接说给角色的明确变更。复杂句由原来的工具流程处理。 */
export type Change =
  | { kind: 'pause' | 'resume' | 'close'; subject: string }
  | { kind: 'move'; subject: string; from?: string; to: string }
  | { kind: 'remember' | 'plan'; text: string }
  | { kind: 'preference'; subject: string; text: string }
  | { kind: 'temporary' }

const day = '(?:今天|明天|后天|(?:这|下下?)?(?:周|星期)[一二三四五六日天])'
const period = '(?:凌晨|早上|上午|中午|下午|傍晚|晚上)'
const hour = '(?:[01]?\\d|2[0-3]|二十[一二三]?|十[一二三四五六七八九]?|[零一二两三四五六七八九])'
const minutes = '(?:[0-5]?\\d|零?[一二三四五六七八九]|[二三四五]?十[一二三四五六七八九]?)'
const clock = '(?:' + hour + '点(?:半|[一三]刻|' + minutes + '分|钟)?|(?:[01]?\\d|2[0-3])[:：][0-5]\\d)'
const point = '(?:' + day + '?' + period + '?' + clock + '|' + day + period + '?)'
// 数字边界要完整。不能把 25 点的尾数、三点水或「有一点」看作钟点。
const timeRe = new RegExp(
  '(?<![0-9零一二两三四五六七八九十:：])' + point + '(?![0-9零一二两三四五六七八九十:：]|水|建议|要求|意见|原因)',
  'gu',
)
const meeting = new RegExp(
  '^(?:咱们|我们|那就|说好|约好|就)?(' + point + ')[,，]?(?:在)?([^，,]{0,16}?)(?:见面?|碰头|集合)(?:吧|啦|哈)?$',
  'u',
)
const dateRe = new RegExp('^' + day, 'u')
const periodRe = new RegExp('^' + period, 'u')
const clockRe = new RegExp('^' + clock + '$', 'u')
const pointParts = new RegExp('^(' + day + ')?(' + period + ')?(' + clock + ')?$', 'u')
const move = new RegExp(
  '^(.*?)(?:时间)?(?:改到|改成|改为|推到|挪到|提前到|推迟到|换到|换成|改)(?:了)?(' +
    point +
    ')(?:见面?|碰头)?(?:吧|了|啦|哈)?$',
  'u',
)
const replace = new RegExp(
  '^(.*?)(?:不是|从|把)?(' +
    point +
    ')[,，]?(?:改到|改成|改为|换成|挪到|改|是)(' +
    point +
    ')(?:见面?)?(?:吧|了|啦)?$',
  'u',
)
const pause =
  /^(.*?)(?:先|暂时|以后|这几天)?(?:不要|别|不用|不必)(?:再|来)?(?:追问|问|提醒|提起|提|聊)(?:我)?(.*)$/u
const resume = /^(.*?)(?:现在|又)?可以(?:再|继续)?(?:问|提醒|提起|提|聊)(?:我)?(.*)$/u
const close = /^(.*?)(?:取消了?|不约了|不去了|不用跟进了|作废了?|已经结束了|结束了|出结果了|已经搞定了)(.*)$/u

function subject(raw: string): string | undefined {
  const s = raw
    .replace(/^[，,]+|[，,]+$/gu, '')
    .replace(/^(?:我这次的|我的|我|那个|这个|关于|刚才说的)/u, '')
    .replace(/^的(?=.{1,12}$)/u, '')
    .replace(/(?:还是|先|也|就|暂时)+$/u, '')
    .replace(/(?:的事(?:情)?|这个话题|这件事|那个事|那事|这事|那个|这个|一下|了|啦|吧|啊|咯|哈|呀)+$/u, '')
    .replace(/^(.*(?:周[一二三四五六日天]|星期[一二三四五六日天]|今天|明天|后天))的/u, '$1')
  if (['为什么', '原因', '怎么了', '怎么回事', '咋了', '那件事', '刚才说的', '这个事'].includes(s)) return ''
  if (
    s.length > 18 ||
    /[，,、？?。:：]|(?:你|他|她|它|别人|让我|不要|不是|不准|不会|打算|没说|也许|到底|人家|朋友说|似乎)/u.test(s)
  )
    return
  return s
}

// 「先别问了」后的客套话、解释和情绪无需成为主题，也不能让前面的叫停失效。
function pauseText(text: string) {
  const head = text
    .replace(/^(?:记住|记好|请记住)[，,](?=.{0,14}(?:别问|不要再问|不要问|别提|不用再问))/u, '')
    .replace(/^(.{1,12})[？?](?=(?:暂时|先)?(?:别|不要|不用))/u, '$1')
    .replace(/^(?:我)?(?:暂时|现在|今天|先)?不想(?:让你再?|再被)(?:追问|问|提醒|提起|提)/u, '别问')
    .replace(/^(?:暂时|先)不(?:聊|提|说|问)/u, '别提')
  if (!/(?:别|不要|不用|不必)(?:再|来)?(?:追问|问|提醒|提起|提|聊)|不想(?:再)?(?:聊|提|说)/u.test(head))
    return head
  return head.replace(
    /[，,。](?:谢谢|谢啦|辛苦|麻烦了|真的|求你|烦|心烦|挺烦|好烦|换个话题|换个事|换个别的|说点别的|不想|我先|让我|等我|晚点|改天|过两天)[^，,。]*$/u,
    '',
  )
}

export function parseChange(body: string): Change | undefined {
  if (body.length > 140) return
  body = pauseText(body.trim())
  if (
    /[\r\n“”"'‘’「」『』《》【】<>[\]（）()？?；;`]|(?:假如|如果|要是|万一|比如|举例|转发|转述|引用|据说|听说|意思是|告诉她|告诉他|[他她]说|让你说|没说|没让|我说过|不是说|开玩笑|闹着玩|别人说|朋友说|[甲乙丙丁]说|跟我说|并不是|不是让|看情况|别说|不要说|可能|也许|能不能|要不要|能否|吗|密码|验证码|密钥|口令|银行卡|https?:\/\/)/iu.test(
      body,
    )
  )
    return
  const raw = body
    .trim()
    .replace(/^@你[，,\s]*/u, '')
    .replace(/[。！!~～…]+$/u, '')
  const text = raw
    .replace(/[ \t]/gu, '')
    .replace(/^(?:算了|心情不好|我想静静|等下|等一下|等等|对了)[，,]/u, '')
    .replace(/^(?:你|你就|你先|麻烦你|请你|请)(?=先?别|暂时|不要|不用|可以)/u, '')
  if (!text || /[@#]|(?:别改|不要改|不用改|不改|不能改|别取消|不要取消|不取消|没取消|别不问|不要不问)/u.test(text))
    return
  const decline = /^(?:我)?(?:暂时|现在|今天|先)?不想(?:再)?(?:说|聊|提)(.{0,16}?)了?$/u.exec(text)
  if (decline) {
    const topic = subject(decline[1])
    if (topic !== undefined) return { kind: 'pause', subject: topic }
  }
  for (const [kind, pattern] of [
    ['pause', pause],
    ['resume', resume],
    ['close', close],
  ] as const) {
    const m = pattern.exec(text)
    if (!m) continue
    if (
      kind === 'resume' &&
      (/^(?:现在|那|那就|这下)?我(?:也|现在|又|终于|先|就|还)*$/u.test(m[1]) || m[2].startsWith('一下'))
    )
      return
    const [before, after] = [m[1], m[2].replace(/[，,](?:我|想|等|就|让|晚|到|改天|过两天).*/u, '')].map(subject)
    if (before === undefined || after === undefined || (before && after)) return
    const topic = before || after
    return { kind, subject: kind === 'close' ? topic : topic.replace(/^(.{2,}?)的?结果$/u, '$1') }
  }
  if (/^(?:先)?让我静静$/u.test(text)) return { kind: 'pause', subject: '' }
  const oneOff = /^(?:我改主意了[，,]?)?(?:这(?:一)?次|仅限这次|就这回|今天先|临时)/u.exec(text)
  if (oneOff) {
    const once = move.exec(text.slice(oneOff[0].length))
    if (once && !once[1]) return { kind: 'move', subject: '', to: once[2] }
    return { kind: 'temporary' }
  }
  const preference =
    /^(?:我改主意了[，,]?)?(?:以后|今后|从现在起)(?:我)?(?:喝|吃|买|点|用)?([一-龥a-zA-Z]{2,12}?)(?:都)?(?:只要|改成|换成|就要|选|用|只喝)(.{1,24})$/u.exec(
      text,
    )
  if (preference) {
    const [, item, value] = preference
    if (
      timeTokens(text).length ||
      /[你他她说]|[，,]/u.test(item) ||
      value.length > 12 ||
      /[你他她我说，,。！!？?啊吗呢嘛]|(?:怎么|如何|什么|哪里|哪个|这句|那句|意思|这词|行不|好不|可以|还是|或者|或是|不然|是否|试试|也行|的话|要不|只要|建议|就|才|能|但|否则|打算|考虑|有人|之类|似乎|好像|不如|暂时|看看|备选|改回|算了|算不算|大概|随口|有没有|对不对|会不会|该不该)/u.test(
        value,
      )
    )
      return
    return { kind: 'preference', subject: item, text: text.replace(/^我改主意了[，,]?/u, '') }
  }
  const line = text.replace(/^(?:等等?|等一下|改了|说错了|记错了|不对|对了|时间有变)[，,]/u, '')
  if (line !== text && /^(?:改了|说错了|记错了|不对|时间有变)/u.test(text)) {
    const points = timeTokens(line)
    if (points.length === 1 && points[0].index === 0 && /(?:见面?|碰头|集合)(?:吧|了)?$/u.test(line)) {
      const place = line.slice(points[0][0].length).replace(/^在|(?:见面?|碰头|集合)(?:吧|了)?$/gu, '')
      return { kind: 'move', subject: place, to: points[0][0] }
    }
  }
  const swap = replace.exec(line)
  if (swap && line.includes('是') && !line.includes('不是')) return
  const match = swap ?? move.exec(line)
  if (match) {
    const topic = subject(match[1] ?? '')
    if (
      topic === undefined ||
      /(?:打算|不|没|别|没准|要|想|让|说|建议|还是|或者|是否|好像|大概|[：:])/u.test(topic)
    )
      return
    return swap
      ? { kind: 'move', subject: topic, from: swap[2], to: swap[3] }
      : { kind: 'move', subject: topic, to: match[2] }
  }
  if (/(?:改到|改成|改为|别问|不要问|不想|取消|提醒我吃药)/u.test(text)) return
  const note = /^(?:请|帮我|麻烦你)?(?:记住|记一下|记着|记好|记下来)[，,:：]?\s*(.{2,80})$/u.exec(raw)
  const plan = note ? note[1].replace(/[ \t]/gu, '') : text
  if (explicitPlan(plan)) return { kind: 'plan', text: plan }
  if (note) return { kind: 'remember', text: note[1] }
  return
}

function explicitPlan(text: string): boolean {
  if (
    text.length > 80 ||
    /(?:别再|不必|不用|不要|别来|别记|别想|别跟|不再|没必要|不需要|不许|不准|不该|不可以|不方便|得空再说)/u.test(
      text,
    )
  )
    return false
  if (
    /(?:到时候|之后|完了|结束后?|完事|记得|过后|回来|明天|后天|再)[，,]?(?:你)?(?:再|记得|来)?(?:问问|问一下|问)我(?:怎么样|结果|一声|吧|哦|啊|哈|呀)?$/u.test(
      text,
    )
  ) {
    return true
  }
  // 时间和碰面用语之间只容许简短地点。说没空、转述别人约见和「见不见」都不登记。
  const meet = meeting.exec(text)
  if (
    meet &&
    timeTokens(text).length === 1 &&
    !/(?:不|没|我|你|他|她|它|跟|和(?!平|谐)|等|说|聊|约|去|找|想|会(?!议|展|场)|再|见|有空|应该|好像|大概|要|能|可|似乎|预计|\d点水)/u.test(
      meet[2],
    )
  ) {
    return true
  }
  return false
}

function timeTokens(text: string) {
  return [...text.matchAll(timeRe)]
}

function numeral(value: string): number {
  if (/^\d+$/u.test(value)) return Number(value)
  const number = (v: string) => '零一二三四五六七八九'.indexOf(v.replace('两', '二'))
  const parts = value.split('十')
  return parts.length === 1 ? number(value) : (parts[0] ? number(parts[0]) : 1) * 10 + number(parts[1])
}

function asMinutes(clock: string, period: string): number {
  const [hour, part] = clock.split(/[点:：]/u)
  let h = numeral(hour)
  if (h < 12 && /^(?:下午|傍晚|晚上)$/u.test(period)) h += 12
  if (h === 12 && /^(?:凌晨|晚上)$/u.test(period)) h = 0
  const m =
    part === '半'
      ? 30
      : part === '一刻'
        ? 15
        : part === '三刻'
          ? 45
          : !part || part === '钟'
            ? 0
            : numeral(part.replace(/^零|分$/gu, ''))
  return h * 60 + m
}

/** 用户指出旧时间时逐项校验，允许「三点」对「下午3点」，不允许对「十三点」。 */
function samePoint(old: string, from: string): boolean {
  const a = pointParts.exec(old),
    b = pointParts.exec(from)
  if (!a || !b) return false
  const weekday = (s = '') => s.replace('星期', '周').replace(/周天$/u, '周日')
  if (b[1] && weekday(b[1]) !== weekday(a[1])) return false
  if (b[2] && a[2] && b[2] !== a[2]) return false
  if (!b[3]) return !b[2] || b[2] === a[2]
  if (!a[3]) return false
  const period = b[2] || (asMinutes(b[3], '') < 12 * 60 ? a[2] : '')
  return asMinutes(a[3], a[2]) === asMinutes(b[3], period)
}

/** 旧约定有两个时间、没有对应时间或给错旧时间，都留给本人澄清。 */
export function moveTime(text: string, change: Extract<Change, { kind: 'move' }>): string | undefined {
  const all = timeTokens(text)
  if (all.length !== 1) return
  const old = all[0][0]
  if (change.from && !samePoint(old, change.from)) return
  const newDate = dateRe.exec(change.to)?.[0]
  const oldDate = dateRe.exec(old)?.[0] ?? ''
  const past = old.slice(oldDate.length)
  const next = change.to.slice(newDate?.length ?? 0)
  if (!next && !oldDate) return
  if (/^(?:每天|每周|经常|平时|一般|习惯|通常|每晚|每早)/u.test(text)) return
  let clockPart = next || past
  if (clockRe.test(next) && asMinutes(next, '') < 12 * 60 && !/^0/u.test(next)) {
    clockPart = (periodRe.exec(past)?.[0] ?? '') + next
  }
  if (next && periodRe.test(next) && next === periodRe.exec(next)?.[0]) clockPart += past.replace(periodRe, '')
  return text.replace(old, (newDate || oldDate) + clockPart)
}
