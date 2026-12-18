import type { EventEnvelope } from 'cortico/core/types.ts'
import { genericMessages, sourceTime } from './modules/together/turn.ts'
import { incomingText } from './chat-events.ts'
import { isInboundChatMessage } from './modules/affinity/world.ts'
import { address, messageId, qqId, qqMessages, type QQMessage } from './qq-messages.ts'
import { RoomSense } from './room.ts'

type Meta = Record<string, unknown>
const object = (m: unknown): m is Meta => !!m && typeof m === 'object' && !Array.isArray(m)
const groupKey = /^(?:[\w-]+[.:])?(?:group|channel|guild|room)[.:][\w-]{1,96}$/i
const qqBot = new Set(['qqbot', 'qq-better', 'qq-final', 'cortico-world-qq-better', 'cortico-world-qq-final'])

interface GroupEvent {
  channel: string
  stream: string
  at: number
  sent?: { id?: string; first: boolean }
  people?: QQMessage[]
  meta: Meta
  event: EventEnvelope
}

function sourceKey(event: EventEnvelope, m: Meta) {
  // 同为 qqbot 的 Final 与 Better 可能共用群号。接入端有提供自身账号时也分开。
  const adapter = event.source === 'qqbot' && typeof m.conv === 'string' ? 'qq-final' : event.source
  return JSON.stringify([adapter, String(m.selfId ?? m.self_id ?? '')])
}

/** 内置 QQ 的确认回执只归档。只取当前会话、时间、消息号，不把原文交给提示或入站处理。 */
export function groupEvent(event: EventEnvelope): GroupEvent | undefined {
  if (event.origin !== 'external' || event.ephemeral) return
  const meta = event.meta ?? {}
  const route = String(event.senderKey ?? '')
  const at = Date.parse(event.ts)
  if (
    !Number.isFinite(at) ||
    at > Date.now() + 300_000 ||
    meta.history ||
    meta.backfill ||
    meta.replay ||
    meta.ephemeral
  )
    return
  if (meta.selfId != null && meta.self_id != null && String(meta.selfId) !== String(meta.self_id)) return
  const base = { event, meta, at: Math.min(Date.now(), at), stream: sourceKey(event, meta) }
  if (event.source === 'qq' && event.type === 'qq.self') {
    const channel = address(meta.conv)
    if (!channel?.startsWith('group:') || meta.direction === 'inbound') return
    if (meta.user_id != null && (!qqId(meta.user_id) || String(meta.user_id) !== route)) return
    if (meta.delivery != null && meta.delivery !== 'accepted') return
    return { ...base, channel, sent: { id: messageId(meta.message_id), first: true } }
  }
  if (event.contextDelivery === 'archive-only') return
  if (qqBot.has(event.source) && event.type === 'qq.sent') {
    if (meta.direction !== 'outbound' || meta.delivery !== 'accepted' || !/^group:[1-9]\d{0,21}$/.test(route))
      return
    if (meta.conv != null && address(meta.conv) !== route) return
    if (meta.group_id != null && 'group:' + qqId(meta.group_id) !== route) return
    const index = meta.segmentIndex ?? 1
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 1) return
    if (
      meta.segmentCount != null &&
      (typeof meta.segmentCount !== 'number' ||
        !Number.isSafeInteger(meta.segmentCount) ||
        index > meta.segmentCount)
    )
      return
    return {
      ...base,
      channel: route,
      sent: { id: messageId(meta.messageId ?? meta.message_id), first: index === 1 },
    }
  }
  if (!isInboundChatMessage(event)) return
  const qq = qqMessages(event)
  const channel = qq?.[0]?.room ?? route
  if (!groupKey.test(channel)) return
  // 复用共同经历的身份检查，避免发送者、房间和私聊标记冲突时猜错对象。
  const generic = qq ? undefined : genericMessages(event, meta)[0]
  if (
    generic &&
    (!/^(?:group|channel|guild|room):/iu.test(generic.room) ||
      generic.account === String(meta.selfId ?? meta.self_id ?? ''))
  )
    return
  const people =
    qq ??
    (generic ? [{ ...generic, room: channel, messageId: messageId(meta.message_id ?? meta.messageId) }] : [])
  if (!people.length || people.some((p) => p.room !== channel)) return
  return { ...base, channel, people }
}

/** 只在整句确实要求免回时劝停。不能因为开头是「我测试」就吞掉后面的新问题。 */
function asksForQuiet(text: string): boolean {
  const parts = text.trim().replace(/[~～。！!]+$/u, '').split(/[，,。！!；;\r\n]/u)
  if (parts.length > 2) return false
  const [request, reason] = parts.map((s) => s.trim())
  const quiet =
    /^(?:这条(?:消息)?|这句|这次)?\s*(?:麻烦你|请你?|你)?\s*(?:先|就)?(?:不用|不必|别|不要)(?:回复?(?:我|这条(?:消息)?|这句)?|接话|说话|理我)了?[呀啊哦哈啦吧]*$/u
  if (!quiet.test(request)) return false
  if (!reason) return true
  // 说明只接受简短测试语；有额外要求或语义不清时交给模型判断。
  const testOnly =
    /^我?(?:就是?|只是?)?在?(?:测试?|试试?)(?:一下|下|个东西)?(?:提醒|通知|推送|功能|群?消息|机器人)?(?:能不能(?:发出去|收到|送达))?[呀啊哦哈啦吧]*$/u
  return testOnly.test(reason)
}

function direction(g: GroupEvent, p: QQMessage, room: RoomSense, m: Meta, at: number) {
  const batch = Array.isArray(g.meta.messages)
  // 只从发言人自己的消息识别追问。旧版 Better 的引用在信封里，缺少可靠编号时不猜被引者。
  const body = (batch ? (typeof m.text === 'string' ? m.text : '') : incomingText(g.event)).trim()
  const native = g.event.source === 'qq'
  const asksAgain =
    /(?:再(?:说|发|打|讲|贴|念)(?:一|下|遍)|你说|你刚|刚才(?:说|发|提)|(?:然后|接下来|下一步)(?:呢|该|怎么)|[?？]\s*$)/u.test(
      body,
    ) && !/(?:不用|不必|别|不要)(?:再|发|说|回|提|问|讲)|先停|算了|不想聊/u.test(body)

  const reply = object(m.reply) ? m.reply : undefined
  const id = messageId(
    m.replyId ??
      m.reply_id ??
      m.replyTo ??
      m.reply_to ??
      reply?.message_id ??
      reply?.messageId ??
      (native ? body.match(/^\[回复#(-?\d{1,22})\]/u)?.[1] : undefined),
  )
  const author = id ? room.author(g.channel, g.stream, id, at) : undefined
  const direct =
    p.atMe ||
    m.mentioned === true ||
    m.replyToMe === true ||
    author === 'self' ||
    (native && m.atMe !== false && /(?:^|\s)@[^\r\n@]{1,64}\(你\)(?=\s|$|[，。！？])/u.test(body))
  if (direct) {
    const ask = body.replace(/^@[^\s@]{1,64}[\s，,：:]+/u, '')
    if (asksForQuiet(ask)) return 'quiet'
    if (/^在(?:不在|吗|嘛|么|不|没)[呀啊呢]?[?？。!！\s]*$/u.test(ask)) return 'ping'
    if (author === 'self' && asksAgain) return 'recheck'
    // 只有点名转向角色的明确提问才提醒。普通 @、转发、引用、免回和往事查询各走原路径。
    if (
      p.atMe &&
      !id &&
      !m.reply &&
      !m.quote &&
      !m.forward &&
      !g.event.text.includes('「引用 ') &&
      !/[@「」]|^\[回复|不用|不必|先别|不要|别回|别接|别说|先停|算了|记得|上次|上回|昨天|昨晚|之前|咱俩/u.test(ask) &&
      /[?？]\s*$|(?:吗|嘛|呗|么)[呀啊呢哦吧～~。！!\s]*$|帮我|帮忙|请问|推荐|怎么|多少/u.test(ask) &&
      room.afterPair(g.channel, g.stream, at)
    )
      return 'invited'
    return 'direct'
  }
  if (author === 'other') return 'other'
  if (
    id ||
    m.reply ||
    m.quote ||
    m.forward ||
    m.replyTo ||
    m.reply_to ||
    m.replyId ||
    m.reply_id ||
    (g.event.source === 'qqbot' && /「引用 /u.test(g.event.text)) ||
    /^(?:\[回复|@你(?:\s|$))/.test(body)
  )
    return 'unknown'
  if (/^@[^\s@]{1,64}(?:\s|$)/u.test(body)) return 'unknown'
  // 公开求助同样值得保留接话机会，不能因为上一句是两个人在聊就挡住。
  if (
    /(?:^|[，,。！!？?\s])(?:大家|大伙|各位|你们|有没有人|有人|谁能|谁会|有谁|群里(?:谁|哪位|有)|来个人|哪位).{0,50}(?:吗|么|不|能|帮|知道|推荐|会|[?？])/u.test(
      body,
    )
  )
    return 'unknown'
  const follow =
    /^(?:那|然后|接着|所以|还有|接下来|再|咋|怎么|为啥|为什么|哪|谁|多少|你说的|你刚|你觉得|你呢|继续|具体|展开|能不能|可以吗)|[?？]\s*$/u
  if (follow.test(body) && room.followsReply(g.channel, g.stream, p.account, at))
    return asksAgain ? 'recheck' : 'follow'
  return 'ambient'
}

/** 观察器与本轮预判共用同一个归属和计数逻辑。 */
export function recordGroup(room: RoomSense, g: GroupEvent) {
  const { channel, at, stream } = g
  const speakers: QQMessage[] = []
  let engaged = false,
    other = false,
    uncertain = false
  let advice: 'quiet' | 'ping' | 'recheck' | 'invited' | undefined
  const first = g.sent
    ? room.record({ channel, stream, at, isBot: true, messageId: g.sent.id, extraSegment: !g.sent.first }) &&
      g.sent.first
    : false
  const parts = g.meta.messages
  const byId = new Map<string, Meta>()
  if (Array.isArray(parts)) {
    uncertain = parts.length !== g.people?.length
    for (const part of parts) {
      if (!object(part)) continue
      const id = messageId(part.platformMessageId ?? part.message_id)
      if (id) byId.set(id, part)
    }
  }
  for (const p of g.people ?? []) {
    const m = Array.isArray(parts) ? (byId.get(p.messageId ?? '') ?? {}) : g.meta
    const sentAt = Math.min(at, sourceTime(Array.isArray(parts) ? (m.ts ?? m.messageTs) : m.messageTs, at))
    if (at - sentAt > FRESH_MS) uncertain = true
    const how = direction(g, p, room, m, sentAt)
    const addressed =
      how === 'direct' || how === 'follow' || how === 'ping' || how === 'recheck' || how === 'invited'
    if (
      !room.record({
        channel,
        stream,
        at: sentAt,
        senderId: p.account,
        messageId: p.messageId,
        mentionedBot: addressed,
      })
    )
      continue
    speakers.push(p)
    engaged ||= addressed
    if (how === 'ping' || how === 'quiet' || how === 'recheck' || how === 'invited') advice = how
    uncertain ||= how === 'unknown'
    other ||= how === 'other'
  }
  if (g.people && (g.meta.atMe === true || g.meta.mentioned === true) && !engaged && advice !== 'quiet')
    uncertain = true
  return { speakers, first, engaged, uncertain, other, advice }
}

const FRESH_MS = 3 * 60_000
const WINDOW_MS = 10 * 60_000

/** 仅根据本轮、同一群的可核验来信附一句建议。历史只用于统计，绝不把原话复制到提示。 */
export function groupHint(
  fresh: readonly EventEnvelope[],
  history: () => readonly EventEnvelope[],
  now = Date.now(),
): string | null {
  const batch: GroupEvent[] = []
  let target: GroupEvent | undefined
  for (const e of fresh) {
    if (e.ephemeral) continue
    if (e.contextDelivery === 'archive-only' && !(e.source === 'qq' && e.type === 'qq.self')) continue
    if (e.origin === 'internal') {
      // 上次投递时产生的快照会晚于投递时的游标。独立任务不借用聊天身份。
      if (
        e.tags?.includes('snapshot') ||
        (e.source === 'humanlike' && (e.type === 'humanlike.style' || e.type === 'together.ready'))
      )
        continue
      return null
    }
    const g = groupEvent(e)
    if (!g) return null
    if (!g.sent) {
      if (now - g.at > FRESH_MS) return null
      target ??= g
    } else if (target) return null
    batch.push(g)
  }
  if (!target) return null
  const { channel, stream, event } = target
  const same = (g: GroupEvent) => g.channel === channel && g.stream === stream && g.event.run === event.run
  if (batch.some((g) => !same(g))) return null
  const local = new RoomSense(() => now)
  for (const e of history()) {
    if (e.run !== event.run || now - Date.parse(e.ts) > WINDOW_MS) continue
    if (e.type === 'qq.recall' || e.type === 'core.withdrawal') {
      local.clear()
      continue
    }
    const g = groupEvent(e)
    if (g && same(g)) recordGroup(local, g)
  }
  let other = false,
    count = 0
  for (const g of batch) {
    const seen = recordGroup(local, g)
    if (seen.advice) {
      if (seen.uncertain || count || g !== batch.at(-1) || g.people?.length !== 1) return null
      if (seen.advice === 'invited')
        return '〔本轮群聊〕最后一条点名问你了。接住这句就好，前面的互聊留给他们。'
      if (seen.advice === 'recheck')
        return '〔本轮群聊〕对方在接着你刚才的话问。就着前文回他，缺了条件可以问清楚。'
      return seen.advice === 'quiet'
        ? '〔本轮群聊〕对方说这条不用回，直接结束这轮。'
        : '〔本轮群聊〕对方只是在喊你，简单应声就好。'
    }
    if (seen.engaged || seen.uncertain || (g.people && !seen.speakers.length)) return null
    count += seen.speakers.length
    other ||= seen.other
  }
  if (!count) return null
  const s = local.snapshot(channel)
  if (other && count === 1) return '〔本轮群聊〕这句在回复另一位群友，可以让他们接着聊。'
  if (s.duoChat) return '〔本轮群聊〕两个人正在接彼此的话，没叫你时可以先旁听，直接结束这轮。'
  if (s.unansweredTurns >= 2 || s.unansweredBubbles >= 3) {
    return '〔本轮群聊〕你刚才已经说了几句，暂时没看出有人在接你的话。可以先等一等，直接结束这轮。'
  }
  return null
}
