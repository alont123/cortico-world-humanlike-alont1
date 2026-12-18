import { createHash } from 'node:crypto'
import type { EventEnvelope, RunPhase, WorldHost } from 'cortico/core/types.ts'
import { incomingText } from '../../chat-events.ts'
import { qqMessages, type QQMessage } from '../../qq-messages.ts'
import { isInboundChatMessage, normalizeAccountId } from '../affinity/world.ts'

/** 只在这一轮内持有正文。持久化归属和重投标识，不存整批消息。 */
export interface TurnLine {
  scope: string
  account: string
  receipt: string
  body: string
  group: boolean
  directed: boolean
  at: number
}
const digest = (...fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')

type Fields = Record<string, unknown>
const record = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v)
const invalid = (m: Fields) =>
  m.self === true ||
  m.isSelf === true ||
  m.bot === true ||
  m.fromSelf === true ||
  m.backfill ||
  m.replay ||
  m.history ||
  m.sourceEvent ||
  m.materialKind ||
  m.ephemeral ||
  m.notice_type ||
  m.noticeType ||
  m.contextDelivery === 'archive-only' ||
  (m.direction != null && m.direction !== 'inbound')

function identity(...values: unknown[]): string | undefined | null {
  const raw = values.filter((v) => v != null)
  if (!raw.length) return undefined
  const ids = raw.map(normalizeAccountId)
  return ids[0] && ids.every((id) => id === ids[0]) ? ids[0] : null
}

const member = (raw: unknown): Fields => (record(raw) ? raw : {})
const roomKey = /^(group|room|channel|chat|guild|thread|server|conversation):(.+)$/iu
const dmKey = /^(?:private|direct|dm):(.+)$/iu

/** 同一个平台可能拿房间地址、也可能拿发言人当 senderKey。二者都要核对。 */
export function genericMessages(e: EventEnvelope, m: Fields): QQMessage[] {
  const key = normalizeAccountId(e.senderKey)
  if (!key || m.messages || m.batch || m.batchCount != null) return []
  const local = e.source === 'console' && e.type === 'console.message' && m.from === key
  const dm = dmKey.exec(key)
  const route = roomKey.exec(key)
  const user = member(m.user),
    sender = member(m.sender),
    author = member(m.author)
  const account = identity(
    m.senderId,
    m.user_id,
    m.userId,
    m.sender_id,
    m.authorId,
    m.author_id,
    sender.id,
    sender.user_id,
    user.id,
    user.user_id,
    author.id,
    member(m.from).id,
    dm?.[1],
    local ? key : undefined,
  )
  if (!account || (route && account === key)) return []
  const conv = member(m.conv),
    target = member(m.target)
  const kind = identity(conv.kind, target.kind)
  const channel = identity(conv.id, target.id, typeof m.conv === 'string' ? m.conv : undefined)
  const rooms = {
    group: identity(m.group_id, m.groupId, member(m.group).id),
    room: identity(m.room_id, m.roomId, member(m.room).id),
    channel: identity(m.channel_id, m.channelId, member(m.channel).id),
    conversation: identity(m.conversation_id, m.conversationId, member(m.conversation).id),
    chat: identity(m.chat_id, m.chatId, member(m.chat).id),
    guild: identity(m.guild_id, m.guildId, member(m.guild).id),
    thread: identity(m.thread_id, m.threadId, member(m.thread).id),
    server: identity(m.server_id, m.serverId),
  }
  const fields = Object.values(rooms)
  if (kind === null || channel === null || fields.includes(null)) return []
  if (route) {
    const named = rooms[route[1].toLowerCase() as keyof typeof rooms]
    if ((named && named !== route[2]) || (channel && channel !== key && channel !== route[2])) return []
  }
  const privateKind = kind && /^(?:private|dm|direct|c2c)$/iu.test(kind)
  const groupKind = (kind && !privateKind) || m.message_type === 'group'
  if ((dm && (groupKind || rooms.group)) || (route && privateKind)) return []
  const hasRoom = !!channel || fields.some(Boolean)
  if (groupKind && !route && !hasRoom) return []
  const group = route || groupKind || (!dm && !privateKind && hasRoom)
  // 未声明地址的普通消息也必须有可信发言人，不能把公共路由本身认作个人。
  const room =
    hasRoom || kind ? (group ? 'group:' : 'private:') + JSON.stringify([key, kind, channel, fields]) : key
  return [{ room, account, atMe: m.atMe === true || m.mentioned === true }]
}

/** Better 的外层时间是第一句话的时间。聚合时以每一条自己的发送时间为准。 */
export function sourceTime(raw: unknown, fallback: number) {
  if (raw == null) return fallback
  const t =
    typeof raw === 'string'
      ? Date.parse(raw)
      : typeof raw === 'number'
        ? raw < 1e11
          ? raw * 1000
          : raw
        : NaN
  return Number.isFinite(t) && t > 0 && t <= Date.now() + 300_000 ? t : fallback
}

/** 同一发送者、同一房间、同一接入端才共用经历。QQ 群路由永远不能充当发言人。 */
export function turnLines(e: EventEnvelope): TurnLine[] {
  const m = e.meta ?? {}
  const local =
    e.origin === 'internal' &&
    e.source === 'console' &&
    e.type === 'console.message' &&
    e.senderKey &&
    m.from === e.senderKey
  if (
    (!local && !isInboundChatMessage(e)) ||
    e.contextDelivery === 'archive-only' ||
    e.ephemeral ||
    invalid(m)
  )
    return []
  const at = Date.parse(e.ts)
  if (!Number.isFinite(at) || !e.source || !Number.isSafeInteger(e.cursor) || e.cursor < 1) return []
  const self = m.selfId ?? m.self_id
  if (
    self != null &&
    (!normalizeAccountId(self) || (m.self_id != null && String(self) !== String(m.self_id)))
  )
    return []
  if (
    e.source === 'qq-official' &&
    (!record(m.target) || !normalizeAccountId(m.target.id) || !e.senderKey?.startsWith('qq-official.'))
  )
    return []
  const qq = qqMessages(e)
  if (qq && !m.conv && /^\d+$/.test(e.senderKey ?? '')) return []
  const people = qq ?? genericMessages(e, m)
  if (
    !people.length ||
    people.length > 128 ||
    (Array.isArray(m.messages) && people.length !== m.messages.length)
  )
    return []
  if (m.batchCount != null && m.batchCount !== people.length) return []
  const result: TurnLine[] = []
  for (const [i, person] of people.entries()) {
    const { account, room } = person
    if (!normalizeAccountId(account) || String(self ?? '') === account) return []
    const part = Array.isArray(m.messages) ? m.messages[i] : undefined
    if (part != null && (!record(part) || invalid(part))) return []
    const msg = part ?? m
    const id = person.messageId ?? normalizeAccountId(msg.platformMessageId ?? msg.message_id)
    // QQ Final 和 Better 都可能注册为 qqbot。Final 的地址是字符串，Better 用结构化 conv。
    const final =
      e.source === 'qqbot' && typeof m.conv === 'string' && (m.receiveKind != null || m.senderPrivate != null)
    const source = final ? ['qqbot', 'final'] : e.source
    const scope = digest(source, String(self ?? ''), room, account)
    const receipt = id ? digest(scope, 'platform', id) : digest(scope, 'event', e.run, e.cursor, e.ts, i)
    const group = roomKey.test(room) || /^qq-official\.(?:group|channel):/.test(room)
    if (qq) {
      // 聚合包只有明确的协议才允许从子项提取正文，不能把甲的信封和乙的正文拼在一起。
      if (
        m.messages != null &&
        (!Array.isArray(m.messages) || (!group && m.messageTextBasis !== 'aggregated-normalized-messages'))
      )
        return []
      for (const fields of [m, msg]) {
        const groupId = fields.groupId
        if (groupId != null && groupId !== 0 && groupId !== '0' && room !== 'group:' + String(groupId))
          return []
      }
    }
    // 不把引用、群历史、昵称、发送说明或多人的外层信封交给改口逻辑。
    let body = ''
    if (
      ![m, msg].some(
        (v) => v.reply || v.quote || v.forward || v.replyTo || v.replyId || v.reply_id || v.quoted,
      )
    ) {
      if (part) {
        if (typeof part.messageText === 'string') body = part.messageText
        else if (
          !group &&
          m.messageTextBasis === 'aggregated-normalized-messages' &&
          typeof part.text === 'string'
        )
          body = part.text
      } else if (local && typeof m.body === 'string') body = m.body
      else if (!qq || e.source === 'qq' || e.source === 'qq-official' || typeof m.messageText === 'string')
        body = incomingText(e)
    }
    let directed = !group || person.atMe
    // 只认内置 QQ 已剥去且核对过消息头的本轮正文，不从昵称、引文或说明里推断自己被叫到。
    if (e.source === 'qq' && group && !part && m.messageText == null && body && body !== e.text) {
      const called = /^@[^\r\n@()]{1,64}\(你\)(?:[\s，,：:]+|$)/u.exec(body)
      if (called && m.atMe !== false) {
        directed = true
        body = body.slice(called[0].length)
      }
    }
    const sent = sourceTime(part ? (part.ts ?? part.messageTs) : m.messageTs, at)
    result.push({ scope, account, receipt, body: body.trim(), group, directed, at: sent })
  }
  return result
}

const WINDOW = 128
/** 宿主在多次工具调用间可继续收信。仅绑定本批已交付的发言，不能查询时临时猜最后一人。 */
export class ConversationTurn {
  private cursor = -1
  // 已归档但还在总线排队的游标。它们会和本轮产生的投影消息交错。
  private held = new Set<number>()
  private collecting = false
  private deliveryEnd = -1
  private canPreview = false
  private current?: TurnLine
  private generation = 0
  private ready: Promise<void> = Promise.resolve()
  private warned = false
  private blocked = false
  private prior?: string

  constructor(
    private host: WorldHost,
    private accept: (line: TurnLine) => void,
  ) {
    this.reset()
  }

  private high() {
    try {
      const n = this.host.store.latestCursor()
      if (Number.isSafeInteger(n) && n >= 0) return n
    } catch {
      /* 没读到边界时不补历史 */
    }
    return -1
  }

  clear() {
    this.generation++
    this.current = undefined
    this.prior = undefined
    this.collecting = false
    this.deliveryEnd = -1
    this.canPreview = false
    this.blocked = false
    this.ready = Promise.resolve()
  }

  reset() {
    this.clear()
    this.held.clear()
    this.cursor = this.high()
  }

  private inspect(events: EventEnvelope[]) {
    let mixed = false
    const withdrawn = new Set(
      events.filter((e) => e.source === 'core' && e.type === 'core.withdrawal').map((e) => e.meta?.cursor),
    )
    const lines: TurnLine[] = []
    // Persona.onDelivery 会在本轮归档来信之后即时补一条 notice（有的还带 recall）。
    // 只放行投递钩子里追加的附注。提前入队的同名通知仍可能是独立唤醒。
    const isDeliveryNote = (e: EventEnvelope) =>
      this.deliveryEnd >= 0 &&
      e.cursor > this.deliveryEnd &&
      e.source === 'persona' &&
      (e.type === 'notice' || e.type === 'recall') &&
      e.contextDelivery == null &&
      !e.senderKey
    // 操作者清队列只通知原 World，日志中的 deliver 字段不会随之改变。独立唤醒和
    // 无法证实的旧聊天出现在同一窗口时，绝不把内部任务当作那位聊天对象。
    if (
      events.some(
        (e) =>
          e.origin === 'internal' &&
          !e.ephemeral &&
          e.contextDelivery !== 'archive-only' &&
          !withdrawn.has(e.cursor) &&
          e.source !== 'console' &&
          !(e.source === 'core' && e.type === 'core.withdrawal') &&
          !isDeliveryNote(e) &&
          !e.tags?.includes('snapshot') &&
          !(
            e.source === 'humanlike' && ['together.ready', 'humanlike.style', 'clock.period'].includes(e.type)
          ),
      )
    ) {
      return { lines, active: undefined, mixed: true }
    }
    let active: TurnLine | undefined
    let run: string | undefined
    for (const event of events) {
      if (
        withdrawn.has(event.cursor) ||
        event.ephemeral ||
        event.contextDelivery === 'archive-only' ||
        event.type === 'qq.sent' ||
        event.type === 'qq.self'
      )
        continue
      if (event.origin === 'internal' && event.source !== 'console') continue
      const batch = turnLines(event)
      if (!batch.length || (active && event.run !== run)) mixed = true
      run = event.run
      for (const line of batch) {
        lines.push(line)
        if ((active && active.scope !== line.scope) || (this.prior && this.prior !== line.scope)) mixed = true
        active = line
      }
    }
    // 同一批可能先归档了后发的消息。相同时间沿用宿主稳定次序，不拿平台消息号推测早晚。
    lines.sort((a, b) => a.at - b.at)
    return { lines, active: lines.at(-1), mixed }
  }

  private receive(events: EventEnvelope[]) {
    const { lines, active, mixed } = this.inspect(events)
    if (mixed) this.blocked = true
    // 自动操作有逐条来源。一次模型工具调用没有这个信息，混批时一律不绑定。
    for (const line of lines) this.accept(line)
    if (!this.blocked) this.current = active
  }

  /** 单消息宿主直接给出已投递的信。 */
  direct(e: EventEnvelope) {
    this.clear()
    this.held.clear()
    if (Number.isSafeInteger(e.cursor)) this.cursor = Math.max(this.cursor, e.cursor)
    if (Number.isSafeInteger(e.cursor)) this.receive([e])
  }

  async get() {
    const generation = this.generation
    await this.ready
    return generation === this.generation ? this.current : undefined
  }

  owns(line: TurnLine) {
    return line === this.current && !this.blocked
  }

  private start() {
    return Math.min(this.cursor + 1, ...this.held)
  }

  // 不消费、不提前提交、也不在入站前读取记录。投递期间只允许同一人的一条明确来信触发提示。
  async preview(): Promise<TurnLine | undefined> {
    const start = this.start(),
      end = this.deliveryEnd,
      generation = this.generation
    if (
      !this.canPreview ||
      !this.collecting ||
      this.blocked ||
      start < 1 ||
      end < start ||
      end - start >= WINDOW
    )
      return
    const batch = await this.read(start, end)
    if (generation !== this.generation || !this.collecting || batch.held.size) return
    const { lines, active, mixed } = this.inspect(batch.events)
    return !mixed && lines.length === 1 && active?.directed ? active : undefined
  }

  private async read(start: number, end: number) {
    const seen = this.cursor,
      previous = this.held
    const held = new Set<number>()
    const fresh = (cursor: number) =>
      cursor >= start && cursor <= end && (cursor > seen || previous.has(cursor))
    await this.host.drainPendingEvents((e) => {
      if (fresh(e.cursor)) held.add(e.cursor)
      return false
    })
    const events = this.host.store
      .range({ fromCursor: start, toCursor: end, limit: WINDOW })
      .filter((e) => fresh(e.cursor) && !held.has(e.cursor))
      .sort((a, b) => a.cursor - b.cursor)
    return { held, events }
  }

  phase(phase: RunPhase) {
    if (phase.state === 'idle' || phase.state === 'handoff') {
      this.clear()
      return
    }
    if (phase.state === 'delivering') {
      this.generation++
      if (phase.round === undefined) {
        this.prior = undefined
        this.blocked = false
      } else {
        this.prior = this.current?.scope ?? this.prior
      }
      this.current = undefined
      this.deliveryEnd = this.high()
      this.canPreview = phase.round === undefined
      this.collecting = true
      return
    }
    if (phase.state !== 'model' || !this.collecting) return
    this.collecting = false
    const generation = this.generation
    const start = this.start()
    const end = this.high()
    if (start < 1 || end < start || end - start >= WINDOW) {
      this.held.clear()
      this.cursor = end
      if (end !== start - 1 || start < 1) this.blocked = true
      return
    }
    // 只检查未投递游标，过滤器始终返回 false，不消费其它 World 的消息。
    const reading = this.read(start, end)
    this.cursor = end
    this.held = new Set()
    this.ready = reading
      .then(({ held, events }) => {
        if (generation !== this.generation) return
        this.held = held
        this.receive(events)
      })
      .catch(() => {
        if (generation !== this.generation) return
        this.current = undefined
        this.blocked = true
        if (!this.warned) this.host.log?.warn?.('一起：本轮未能核对会话，跳过共同经历。')
        this.warned = true
      })
  }
}
