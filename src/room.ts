/** 一群一个十分钟窗口。只记方向、发言人、消息号和时间，不记正文。 */
const WINDOW_MS = 10 * 60_000
const DUO_WINDOW_MS = 3 * 60_000
const DUO_MIN_MSGS = 6
const MAX_EVENTS_PER_CHANNEL = 60
const MAX_CHANNELS = 48

export interface RoomMessageEvent {
  channel: string
  /** 同一个群号经不同接入端、账号送达时，不接续旧窗口。 */
  stream?: string
  senderId?: string
  isBot?: boolean
  mentionedBot?: boolean
  messageId?: string
  extraSegment?: boolean
  at?: number
}

interface StoredEvent {
  at: number
  senderId: string
  isBot: boolean
  mentionedBot: boolean
  messageId?: string
  extraSegment?: boolean
}

interface ChannelWindow {
  stream?: string
  events: StoredEvent[]
  lastInboundAt: number
  lastSpeaker: string
}

export interface RoomSnapshot {
  msgCount: number
  activeHumans: number
  /** 发出去的气泡在消息中的占比。一个发送动作可能拆成几条。 */
  botRatio: number
  botTurns: number
  botBubbles: number
  unansweredTurns: number
  unansweredBubbles: number
  duoChat: boolean
  /** 最近一条消息明确在找角色，后续旁聊不沿用旧点名。 */
  recentlyMentioned: boolean
  idleMs: number
  lastSpeaker: string
}

export function normalizeChannelKey(raw: string): string {
  const s = String(raw ?? '').trim()
  if (!s) return 'default'
  return s.replace(/\./g, ':').replace(/:+/g, ':').toLowerCase()
}

function pairTalking(events: StoredEvent[], now: number, size: number) {
  const last = events.filter((e) => now - e.at <= DUO_WINDOW_MS).slice(-size)
  return (
    last.length === size &&
    last.every((e) => !e.isBot && e.senderId && !e.mentionedBot) &&
    new Set(last.map((e) => e.senderId)).size === 2 &&
    last.filter((e) => e.senderId === last[0].senderId).length >= 2 &&
    last.filter((e) => e.senderId !== last[0].senderId).length >= 2 &&
    last.filter((e, i) => i && e.senderId !== last[i - 1].senderId).length >= 2
  )
}

export class RoomSense {
  private readonly channels = new Map<string, ChannelWindow>()

  constructor(private readonly now: () => number = () => Date.now()) {}

  clear(): void {
    this.channels.clear()
  }

  private recent(channel: string, stream: string | undefined, now: number) {
    const win = this.channels.get(normalizeChannelKey(channel))
    if (!win || (stream !== undefined && win.stream !== stream)) return []
    return win.events.filter((e) => e.at >= now - WINDOW_MS && e.at <= now)
  }

  author(channel: string, stream: string, id: string, at: number): 'self' | 'other' | undefined {
    const rows = this.recent(channel, stream, at).filter((e) => e.messageId === id)
    return rows.length === 1 ? (rows[0].isBot ? 'self' : 'other') : undefined
  }

  /** 本句是明确点名的提问时，向前看同一窗口里此前的五句。 */
  afterPair(channel: string, stream: string, at: number): boolean {
    return pairTalking(this.recent(channel, stream, at), at, DUO_MIN_MSGS - 1)
  }

  /** 只在这位发言人紧接角色上一条回复时，才考虑无点名的短追问。 */
  followsReply(channel: string, stream: string, who: string, at: number): boolean {
    const events = this.recent(channel, stream, at)
    const last = events.at(-1)
    if (!last?.isBot || at - last.at > 120_000) return false
    const prior = events.reverse().find((e) => !e.isBot)
    return !!who && prior?.senderId === who && at - prior.at <= DUO_WINDOW_MS
  }

  /** 返回是否是新的可计数气泡。平台重投相同消息号时不重复记账。 */
  record(ev: RoomMessageEvent): boolean {
    const key = normalizeChannelKey(ev.channel)
    const at = Number.isFinite(ev.at) ? (ev.at as number) : this.now()
    let win = this.channels.get(key)
    if (!win || win.stream !== ev.stream) {
      if (!win && this.channels.size >= MAX_CHANNELS) {
        const oldest = this.channels.keys().next().value
        if (oldest) this.channels.delete(oldest)
      }
      win = { stream: ev.stream, events: [], lastInboundAt: 0, lastSpeaker: '' }
    }
    const senderId = String(ev.senderId ?? '').trim()
    const isBot = Boolean(ev.isBot)
    win.events = win.events.filter((e) => e.at >= at - WINDOW_MS)
    if (ev.messageId && win.events.some((e) => e.isBot === isBot && e.messageId === ev.messageId))
      return false
    win.events.push({
      at,
      senderId,
      isBot,
      mentionedBot: !!ev.mentionedBot,
      messageId: ev.messageId,
      extraSegment: ev.extraSegment,
    })
    if (win.events.length > MAX_EVENTS_PER_CHANNEL) win.events.shift()
    if (!isBot) {
      win.lastInboundAt = Math.max(win.lastInboundAt, at)
      if (ev.senderId !== undefined) win.lastSpeaker = senderId
    }
    this.channels.delete(key)
    this.channels.set(key, win)
    return true
  }

  lastSpeakerOf(channel: string): string {
    const win = this.channels.get(normalizeChannelKey(channel))
    return win && this.now() - win.lastInboundAt <= WINDOW_MS ? win.lastSpeaker : ''
  }

  snapshot(channel: string, now = this.now()): RoomSnapshot {
    const win = this.channels.get(normalizeChannelKey(channel))
    const evs = this.recent(channel, undefined, now)
    const humans = new Set<string>()
    let botBubbles = 0,
      botTurns = 0,
      unansweredTurns = 0,
      unansweredBubbles = 0
    for (const e of evs) {
      if (e.isBot) {
        botBubbles++
        unansweredBubbles++
        if (!e.extraSegment) {
          botTurns++
          unansweredTurns++
        }
      } else {
        if (e.senderId) humans.add(e.senderId)
        if (e.mentionedBot) unansweredTurns = unansweredBubbles = 0
      }
    }
    const recentlyMentioned = evs.at(-1)?.mentionedBot === true
    const duoChat = pairTalking(evs, now, DUO_MIN_MSGS)
    return {
      msgCount: evs.length,
      activeHumans: humans.size,
      botRatio: evs.length ? botBubbles / evs.length : 0,
      botTurns,
      botBubbles,
      unansweredTurns,
      unansweredBubbles,
      duoChat,
      recentlyMentioned,
      idleMs: win?.lastInboundAt ? Math.max(0, now - win.lastInboundAt) : Number.POSITIVE_INFINITY,
      lastSpeaker: win && now - win.lastInboundAt <= WINDOW_MS ? win.lastSpeaker : '',
    }
  }

  /** 仅查群况时显示。自动提示另需核验本轮收件人和批次。 */
  renderGroupCue(channel: string, now = this.now()): string {
    const snap = this.snapshot(channel, now)
    if (snap.recentlyMentioned) return '群里此刻：刚有人在找你。'
    if (snap.duoChat) return '群里此刻：两个人聊得挺密，没叫你时可以旁听。'
    if (snap.unansweredTurns >= 2) return '群里此刻：上两次开口后像是没人接话，先等等。'
    if (snap.unansweredBubbles >= 3 || (snap.botRatio >= 0.5 && snap.msgCount >= 4)) {
      return '群里此刻：最近你发的消息占比偏高，先听听。'
    }
    if (snap.activeHumans >= 3 && snap.msgCount >= 6) return '群里此刻：大家聊得正热。'
    if (snap.idleMs >= 20 * 60_000 && Number.isFinite(snap.idleMs)) return '群里此刻：冷了好一会儿了。'
    return ''
  }

  isOthersTalking(channel: string, now = this.now()): boolean {
    const snap = this.snapshot(channel, now)
    return snap.duoChat || (snap.activeHumans >= 2 && snap.msgCount >= 6 && !snap.recentlyMentioned)
  }
}
