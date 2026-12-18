/**
 * 「一起」World：把她和他之间发生过的事、以及还没聊完的话头记在一条线上。
 *
 * 别的 World 各管一段：`life` 是她自己的时间线，`affinity` 是对别人的交情，
 * `gaming` 是他此刻在玩什么。这里管的是**两个人之间**——一起做过什么、
 * 聊到哪没聊完。那些东西原先只能靠她手写进 MEMORY.md，而她只在「一段事做完」时写，
 * 于是中间那些「下次还该接上」的话头全烂在聊天记录里。
 *
 * 旧记录没有会话归属时只留在本地。明确改口更新同一条有效记录。
 */
import { ConversationTurn, type TurnLine } from './turn.ts'
import { moveTime, parseChange, type Change } from './changes.ts'
import { loadPauses, setPause, topicKey, topicPaused, type TopicPause } from './pauses.ts'
import {
  asksToEdit,
  overlaps,
  terms,
  asksAboutPast,
  isLookupQuestion,
  relevant,
  isPastRelativeDate,
  hasDate,
} from './topics.ts'
import { isWorkRequest } from '../../scenes.ts'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  EventEnvelope,
  RunPhase,
  ToolDef,
  World,
  WorldWebUiDecl,
  WorldHost,
} from 'cortico/core/types.ts'
import type { Language } from 'cortico/core/language.ts'
import { nowIso } from 'cortico/core/util.ts'
import { readJsonSafe, writeJsonAtomic } from '../../store-util.ts'
import { TOGETHER_CONFIG_GROUP, type TogetherConfigSection } from './config.ts'

const ENV_PROMPT_FILE = fileURLToPath(new URL('../../ENV_PROMPT.md', import.meta.url))

/** 一条记下来的共同经历。 */
interface Attribution {
  /** 缺少归属的旧档保留在本地，不猜测所有者。 */
  scope?: string
  receipt?: string
  changedAt?: string
  sourceAt?: number
  /** 直接从可信来信记下的事实，不能由模型在闲聊时自行重写。 */
  direct?: boolean
  /** 「明天」「周五」等相对日期所依据的原话日期，暂停和恢复不刷新它。 */
  referenceDay?: string
}
export interface Moment extends Attribution {
  id?: string
  at: string
  /** 谁开的头。她说的话多半是他先提起来的，这个字段是给自己看的。 */
  kind: 'session' | 'said' | 'first' | 'open'
  text: string
  /** 这条属于哪个话头（如果是为一个话头留的） */
  threadId?: string
  /** 随约定变更而失效的关联细节。旧档按第一版处理。 */
  threadRevision?: number
  /** 这条记在谁身上（`worlds.together.favoredKey` 配了才有）。账要能自己说清记的是谁。 */
  who?: string
}

/** 一个还悬着的话头：开了口、等下文。 */
export interface Thread extends Attribution {
  revision?: number
  paused?: boolean
  offered?: boolean
  id: string
  at: string
  text: string
  /** 什么时候该接上，`nowIso` 格式；空 = 她自己拿捏 */
  followAfter?: string
  resolvedAt?: string
  /** 结掉时的一句话：后来怎么了 */
  outcome?: string
  /** 超期自动标掉，不进提示词 */
  expired?: boolean
}

export interface TogetherData {
  version: 1
  moments: Moment[]
  threads: Thread[]
  /** 一天记了几条，用来执行上限。只留最近两天，别的删掉。 */
  perDay: Record<string, number>
  nextThreadId: number
  nextMomentId: number
  receipts: string[]
  pauses: TopicPause[]
}

/*
 * 空数据要**每次新建**，不能共用一个常量。
 *
 * `{ ...EMPTY }` 只复制一层，`moments` 和 `threads` 还是同一个数组：读文件失败
 * 之后继续往里记，那些记录会渗进下一个实例，而这个 World 只该有一个实例——
 * 于是症状是「刚清空的账里冒出了别处的记录」，查起来毫无线索。
 */
function emptyData(): TogetherData {
  return {
    version: 1,
    moments: [],
    threads: [],
    perDay: {},
    nextThreadId: 1,
    nextMomentId: 1,
    receipts: [],
    pauses: [],
  }
}

/** 记的时候的长度上限。 */
const TEXT_MAX = 200

const KINDS: ReadonlyArray<Moment['kind']> = ['session', 'said', 'first', 'open']

export class TogetherWorld implements World {
  readonly id = 'together'
  private readonly file: string
  private turn?: ConversationTurn
  // 同批里最后一条可能只是「嗯」。这次的明确改口和暂停要管到本轮工具结束。
  private directive?: { scope: string; kind: Change['kind'] | 'decline'; receipt: string }
  // 只记本轮范围的时间戳。说话人刚在本群提供过上下文时，不能用空存档暗示忘记了。
  private recentGroup = new Map<string, number>()
  private armed = false
  private offered?: Thread
  private data: TogetherData = emptyData()
  private host: WorldHost | null = null
  private flushTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly opts: {
      cfg: TogetherConfigSection
      dataDir: string
      timezone: string
      groupCues?: boolean
    },
  ) {
    this.file = join(opts.dataDir, 'together.json')
  }

  // ── 落盘 ────────────────────────────────────────────────────────────────

  private load(): void {
    const raw = readJsonSafe<unknown>(this.file, () => null, 'together.json')
    if (!raw || typeof raw !== 'object') {
      this.data = emptyData()
      return
    }
    const obj = raw as Partial<TogetherData>
    this.data = {
      version: 1,
      moments: Array.isArray(obj.moments) ? obj.moments.filter(isMoment) : [],
      threads: Array.isArray(obj.threads) ? obj.threads.filter(isThread) : [],
      perDay: obj.perDay && typeof obj.perDay === 'object' && !Array.isArray(obj.perDay) ? obj.perDay : {},
      nextThreadId: nextId(obj.nextThreadId, obj.threads, 't'),
      nextMomentId: nextId(obj.nextMomentId, obj.moments, 'm'),
      pauses: loadPauses(obj.pauses),
      receipts: Array.isArray(obj.receipts)
        ? obj.receipts.filter((s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)).slice(-512)
        : [],
    }
  }

  /** 改动后隔一拍再写。她可能连着记好几条，不必每条都落。 */
  private scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(
      () => {
        this.flushTimer = null
        this.flush()
      },
      Math.max(100, this.opts.cfg.flushMs),
    )
    this.flushTimer.unref?.()
  }

  private flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    try {
      writeJsonAtomic(this.file, this.data, 1)
    } catch (e) {
      this.host?.log.warn(`「一起」的记录写不进去: ${String(e)}`)
    }
  }

  /** 备份导入前调用：把旧状态落盘，避免延迟写在导入后覆盖新文件。 */
  flushPending(): void {
    this.flush()
  }

  /** 备份恢复后重读磁盘。 */
  reload(): void {
    this.recentGroup.clear()
    this.turn?.reset()
    this.directive = undefined
    this.offered = undefined
    this.load()
    this.arm()
  }

  // ── 查询与整理 ──────────────────────────────────────────────────────────

  private today(): string {
    return nowIso(this.opts.timezone).slice(0, 10)
  }

  private dayCount(): number {
    return this.data.perDay[this.today()] ?? 0
  }

  /** 仍算数的经历：窗口内的、最近 keepDays 天的。 */
  private liveMoments(): Moment[] {
    const cutoff = Date.now() - this.opts.cfg.keepDays * 86_400_000
    return this.data.moments.filter((m) => {
      const t = Date.parse(m.changedAt ?? m.at)
      return Number.isFinite(t) && t >= cutoff
    })
  }

  /**
   * 仍该提醒的话头：没结掉、没过期、没超期。
   *
   * `followAfter` 到了的排在前面 —— 该接上的比还可以再等等的更值得先说。
   */
  private liveThreads(): Thread[] {
    const expireMs = this.opts.cfg.threadExpireDays * 86_400_000
    const now = Date.now()
    const out: Thread[] = []
    for (const t of this.data.threads) {
      if (!t.scope || t.resolvedAt || t.expired) continue
      const opened = Date.parse(t.changedAt ?? t.at)
      if (!Number.isFinite(opened)) continue
      if (now - opened > expireMs) {
        // 标掉而不是删掉：她还能看到「这事我没跟进」，但不会再被提醒
        t.expired = true
        this.scheduleFlush()
        continue
      }
      out.push(t)
    }
    const due = (t: Thread): number => {
      if (!t.followAfter) return Number.POSITIVE_INFINITY
      const d = Date.parse(t.followAfter)
      return Number.isFinite(d) ? d : Number.POSITIVE_INFINITY
    }
    return out.sort((a, b) => due(a) - due(b) || Date.parse(a.at) - Date.parse(b.at))
  }

  /** 整个宿主共享前缀。经历和姓名只在已核实对象的工具调用中读取。 */
  envPromptVars(): Record<string, string> {
    return { 'together.who': '', 'together.block': '' }
  }

  /** 整理过期话头并裁剪过老的已结/过期存档（保留最近 30 条），返回只读统计计数。 */
  pruneStaleAndStats(now = Date.now()): {
    openThreads: number
    staleOpenThreads: number
    archivedPruned: number
  } {
    const live = this.liveThreads()
    const staleOpenThreads = live.filter((t) => {
      if (!t.scope || t.paused) return false
      const opened = Date.parse(t.changedAt ?? t.at)
      return Number.isFinite(opened) && now - opened >= 14 * 86_400_000
    }).length

    const openList = this.data.threads.filter((t) => !t.resolvedAt && !t.expired)
    const closedList = this.data.threads.filter((t) => !!t.scope && (t.resolvedAt || t.expired))
    const legacy = this.data.threads.filter((t) => !t.scope && (t.resolvedAt || t.expired))
    let archivedPruned = 0
    if (closedList.length > 30) {
      archivedPruned = closedList.length - 30
      this.data.threads = [...openList, ...legacy, ...closedList.slice(-30)]
      this.scheduleFlush()
    }
    return { openThreads: live.filter((t) => t.scope && !t.paused).length, staleOpenThreads, archivedPruned }
  }

  tools(): ToolDef[] {
    return togetherToolDecls().map((tool) => ({
      ...tool,
      handler: async (args, ctx) => {
        // Cortico 另起的独立分支有 role，没有主循环 round，不能借正在聊天的人的身份。
        if (ctx?.role && ctx.round == null) return unavailable
        const turn = this.turn
        const line = await turn?.get()
        if (!line || !turn?.owns(line) || !this.permitted(line) || turn !== this.turn || ctx?.signal?.aborted)
          return unavailable
        return this.dispatch(tool.name.slice('humanlike_together_'.length), args, line)
      },
    }))
  }

  private permitted(line: TurnLine) {
    const key = String(this.opts.cfg.favoredKey ?? '').trim()
    return !key || key === line.account
  }

  private mark(line: TurnLine) {
    if (!this.data.receipts.includes(line.receipt)) {
      this.data.receipts.push(line.receipt)
      if (this.data.receipts.length > 512) this.data.receipts.shift()
    }
    this.scheduleFlush()
    this.arm()
  }

  private held(scope: string, text: string) {
    return topicPaused(this.data.pauses, scope, text)
  }

  private covered(scope: string, text: string) {
    if (this.held(scope, text)) return true
    return this.data.threads.some(
      (t) =>
        t.scope === scope &&
        t.paused &&
        !t.expired &&
        !t.resolvedAt &&
        !this.held(scope, t.text) &&
        (topicKey(t.text) === topicKey(text) || overlaps(terms(t.text), text)),
    )
  }

  private topics(scope: string, includePaused = false) {
    return this.liveThreads().filter(
      (t) => accepted(t, scope) && (includePaused || (!t.paused && !this.held(scope, t.text))),
    )
  }

  private memories(scope: string) {
    const versions = new Map(this.topics(scope).map((t) => [t.id, t.revision ?? 0]))
    return this.liveMoments().filter(
      (m) =>
        accepted(m, scope) &&
        !this.covered(scope, m.text) &&
        (!m.threadId || versions.get(m.threadId) === (m.threadRevision ?? 0)),
    )
  }

  private remember(line: TurnLine, text: string, kind: Moment['kind'], threadId?: string) {
    if (this.covered(line.scope, text)) return paused
    if (this.dayCount() >= this.opts.cfg.maxMomentsPerDay) return '今天的经历已经记满了。'
    const id = 'm' + this.data.nextMomentId++
    this.data.moments.push({
      id,
      kind,
      at: nowIso(this.opts.timezone),
      scope: line.scope,
      receipt: line.receipt,
      sourceAt: line.at,
      text,
      ...(this.directive?.kind === 'remember' ? { direct: true } : {}),
      ...(threadId
        ? { threadId, threadRevision: this.topics(line.scope).find((t) => t.id === threadId)?.revision ?? 0 }
        : {}),
    })
    this.data.perDay = { [this.today()]: this.dayCount() + 1 }
    this.mark(line)
    return '已记下经历 ' + id + '。'
  }

  private plan(line: TurnLine, text: string, hours?: number) {
    if (this.covered(line.scope, text)) return paused
    const day = nowIso(this.opts.timezone, new Date(line.at)).slice(0, 10)
    if (isPastRelativeDate(text, day, this.today())) return '这条旧消息里的日期已经过去，未新建待续话题。'
    const id = 't' + this.data.nextThreadId++
    const thread: Thread = {
      id,
      at: nowIso(this.opts.timezone),
      scope: line.scope,
      receipt: line.receipt,
      sourceAt: line.at,
      text,
    }
    if (hasDate(text)) thread.referenceDay = day
    if (this.directive?.kind === 'plan') thread.direct = true
    if (hours) thread.followAfter = nowIso(this.opts.timezone, new Date(Date.now() + hours * 3_600_000))
    this.data.threads.push(thread)
    this.mark(line)
    return '已记下待续话题 ' + id + '。'
  }

  private revise(item: Moment | Thread, line: TurnLine, text: string, hours?: number, direct = false) {
    if (item.sourceAt && line.at < item.sourceAt) return false
    if (direct) item.direct = true
    if (!('kind' in item) && item.text !== text) item.revision = (item.revision ?? 0) + 1
    item.text = text
    item.sourceAt = line.at
    item.changedAt = nowIso(this.opts.timezone)
    item.receipt = line.receipt
    if (!('kind' in item)) {
      // 原时间已失效。没有新的明确时间就不再标记旧的到点提醒。
      delete item.offered
      if (!hasDate(text)) delete item.referenceDay
      else if (!item.referenceDay || !direct || hasDate(line.body)) {
        item.referenceDay = nowIso(this.opts.timezone, new Date(line.at)).slice(0, 10)
      }
      if (hours) item.followAfter = nowIso(this.opts.timezone, new Date(Date.now() + hours * 3_600_000))
      else delete item.followAfter
    }
    this.mark(line)
    return true
  }

  private move(line: TurnLine, change: Extract<Change, { kind: 'move' }>) {
    // 点明主题时，允许本人修订已暂停的那件事。修订不会解除静默。
    const explicit = !!change.subject
    const rows = [
      ...this.topics(line.scope, explicit),
      ...this.memories(line.scope).filter((m) => !m.threadId),
    ]
    const found = rows.flatMap((row) => {
      if (!inTopic(row.text, change.subject)) return []
      // 一句带时间的生活习惯不是尚未履行的约定。
      if ('kind' in row && !/(?:见面|见$|碰头|开会|集合|出发|约好|会面|面试|预约)/u.test(row.text)) return []
      const text = moveTime(row.text, change)
      return text && text.length <= TEXT_MAX ? [{ row, text }] : []
    })
    if (found.length === 1 && found[0].row.text !== found[0].text) {
      this.revise(found[0].row, line, found[0].text, undefined, true)
    }
  }

  private observe(line: TurnLine) {
    if (!this.permitted(line)) return
    if (this.opts.groupCues && this.opts.cfg.autoTrack && line.group && line.body) {
      const at = Math.max(this.recentGroup.get(line.scope) ?? 0, line.at)
      this.recentGroup.delete(line.scope)
      if (this.recentGroup.size >= 128) {
        const oldest = this.recentGroup.keys().next().value
        if (oldest) this.recentGroup.delete(oldest)
      }
      this.recentGroup.set(line.scope, at)
    }
    const { scope, receipt } = line
    if (
      /(?:别|不要|不用|不许|不必)(?:帮我|替我|给我|再)?(?:记下|记住|记录|存档|保存|记这|记了)|(?:密码|验证码|密钥|银行卡|口令)/u.test(
        line.body,
      )
    ) {
      this.directive = { scope, receipt, kind: 'decline' }
      return
    }
    if (!this.opts.cfg.autoTrack) return
    const change = parseChange(line.body)
    if (!change) {
      // 模型不能拿一条明确的否定、设想或征求意见来改写已有事实。
      if (
        /(?:不改|别改|不要改|不取消|别取消|不要取消|如果|假如|要是|别记|先不|看情况|[？?]|怎么样|还是|或者)/u.test(
          line.body,
        ) &&
        /(?:改|换|约|问|取消|要|只喝|记|提醒)/u.test(line.body)
      )
        this.directive = { scope, receipt, kind: 'decline' }
      return
    }
    // 在群里只自动记明确叫到自己的话。暂停跟进始终尊重本人的意思。
    if (!line.directed && change.kind !== 'pause') return
    this.directive = { scope, receipt, kind: change.kind }
    if (change.kind === 'temporary' || this.data.receipts.includes(receipt)) return
    switch (change.kind) {
      case 'remember':
        this.remember(line, change.text, 'said')
        return
      case 'plan':
        if (this.topics(line.scope, true).length < 32) this.plan(line, change.text)
        return
      case 'preference': {
        const prefs = this.memories(line.scope).filter(
          (m) =>
            m.kind === 'said' &&
            !m.threadId &&
            inTopic(m.text, change.subject) &&
            /(?:喜欢|只要|不要|只喝|习惯|改成|换成|就要|偏好)/u.test(m.text),
        )
        if (prefs.length === 1) this.revise(prefs[0], line, change.text, undefined, true)
        return
      }
      case 'move':
        this.move(line, change)
        return
    }
    this.changeTopic(line, change)
  }

  private changeTopic(line: TurnLine, change: Extract<Change, { kind: 'pause' | 'resume' | 'close' }>) {
    const { scope, at } = line
    const { kind } = change
    let subject = change.subject
    const all = this.topics(scope, true)
    const holds = this.data.pauses.filter((p) => p.scope === scope && !p.released)
    if (!subject && kind === 'resume' && holds.length) {
      // 对方只说「现在可以问了」，不能一口气恢复好几件事。
      if (
        holds.length !== 1 ||
        all.filter((t) => t.paused).length > 1 ||
        all.some((t) => t.paused && !inTopic(t.text, holds[0].topic))
      )
        return
      subject = holds[0].topic
    }
    const matches = all.filter((t) => inTopic(t.text, subject))
    const rows = matches.filter((t) => (!t.sourceAt || at >= t.sourceAt) && (kind !== 'resume' || t.paused))
    if (kind === 'close' && (matches.length !== 1 || rows.length !== 1)) return
    if (kind === 'resume' && !subject && rows.length !== 1) return
    if (subject && kind !== 'close') {
      const seen = this.data.pauses.find((p) => p.scope === scope && p.topic === topicKey(subject))
      if ((matches.length && matches.every((t) => (t.sourceAt ?? 0) > at)) || (seen && seen.at > at)) return
      // 未被叫到时，只影响本人已经留过的事，不据路人闲聊建立新条目。
      if (
        !line.directed &&
        !seen &&
        !matches.length &&
        !this.memories(scope).some((m) => inTopic(m.text, subject))
      )
        return
      if (!setPause(this.data.pauses, scope, subject, at, kind === 'pause')) return
      this.mark(line)
    }
    for (const t of rows) {
      t.sourceAt = at
      if (kind === 'close') t.resolvedAt = nowIso(this.opts.timezone)
      else t.paused = kind === 'pause'
    }
    if (rows.length) this.mark(line)
  }

  private dispatch(action: string, args: Record<string, unknown>, line: TurnLine): string {
    const scope = line.scope
    const id = str(args.id)
    const topics = this.topics(scope)
    if (action === 'recall' || (action === 'resolve' && !id)) {
      if (
        action === 'recall' &&
        args.query != null &&
        (typeof args.query !== 'string' || args.query.length > 48 || !topicKey(args.query))
      )
        return '[bad input] 请用一个简短的关键词查阅。'
      const query = action === 'recall' ? topicKey(str(args.query)) : ''
      const memories = action === 'recall' ? this.memories(scope) : []
      const selected = new Set(relevant([...topics, ...memories], line.body, query))
      const related = topics.filter((t) => selected.has(t))
      if (action === 'resolve') {
        return related.length
          ? related.map((t) => t.id + '　' + describeTopic(t)).join('\n')
          : '没有悬着的话头。'
      }
      const n = Number.isSafeInteger(args.limit) ? Math.max(1, Math.min(50, Number(args.limit))) : 10
      const notes = memories
        .filter((m) => selected.has(m))
        .reverse()
        .sort((a, b) => Date.parse(b.changedAt ?? b.at) - Date.parse(a.changedAt ?? a.at))
      const rows = [
        ...notes.slice(0, n).map((m) => '经历 ' + m.id + ' ' + (m.changedAt ?? m.at) + '　' + m.text),
        ...related
          .slice(0, n)
          .map(
            (t) =>
              '待续 ' +
              t.id +
              (t.followAfter ? '（' + t.followAfter + ' 后）' : '') +
              '　' +
              describeTopic(t),
          ),
      ]
      if (rows.length) return ['本轮对象的登记资料，仅供参考。', ...rows].join('\n')
      return query || isLookupQuestion(line.body)
        ? '这里没找到与这件事相关的记录。'
        : '这里还没有可回忆的事。'
    }
    const guard = this.directive?.scope === scope ? this.directive : undefined
    if (guard && !(action === 'thread' && guard.kind === 'plan' && guard.receipt === line.receipt)) {
      if (guard.kind === 'temporary') return '只在这一次使用，未改长期记录。'
      if (guard.kind === 'pause' || guard.kind === 'decline') return '对方要求停下，本轮不再写入。'
      return '本轮以当事人的原话为准，未额外写入。可先核对当前记录。'
    }
    if (action === 'resolve') {
      const t = topics.find((t) => t.id === id)
      if (!t) return noMatch
      if (this.opts.cfg.autoTrack && t.direct && !asksToEdit(line.body, t)) return noEdit
      if (t.sourceAt && line.at < t.sourceAt) return '已有更新的记录。'
      t.resolvedAt = nowIso(this.opts.timezone)
      const outcome = str(args.outcome)
      if (outcome) t.outcome = outcome.slice(0, TEXT_MAX)
      this.mark(line)
      return '已结束 ' + id + '。'
    }
    const text = str(args.text)
    if (!text || text.length > TEXT_MAX) return '[bad input] 请用 1 到 200 字记一件事。'
    if (this.covered(scope, text)) return paused
    const hrs = args.followAfterHours
    if (hrs != null && (typeof hrs !== 'number' || !Number.isFinite(hrs) || hrs < 0 || hrs > 1440)) {
      return '[bad input] followAfterHours 应为 0 到 1440 间的小时数。'
    }
    const hours = typeof hrs === 'number' ? hrs : undefined
    const who = str(args.who)
    if (args.who != null && typeof args.who !== 'string') return unavailable
    const name = str(this.opts.cfg.favoredName)
    if (
      who &&
      who !== line.account &&
      !(str(this.opts.cfg.favoredKey) && (who === name || who === name + '(' + line.account + ')'))
    ) {
      return unavailable
    }
    if (action === 'revise') {
      if (!id) return noMatch
      const found = [...topics, ...this.memories(scope)].find((row) => row.id === id)
      if (!found) return noMatch
      if (this.opts.cfg.autoTrack && found.direct && !asksToEdit(line.body, found)) return noEdit
      return this.revise(found, line, text, hours) ? '已按新内容更新 ' + id + '。' : '已有更新的记录。'
    }
    const same = [...this.data.threads, ...this.data.moments].find(
      (row) => row.scope === scope && row.receipt === line.receipt && row.text === text,
    )
    // 明确约定可能先由入站消息建好。模型补上等待时间时，只给同一条记录补一次。
    if (action === 'thread' && hours && guard?.kind === 'plan') {
      const plan = topics.find((t) => t.receipt === line.receipt)
      if (plan && !plan.followAfter) {
        plan.followAfter = nowIso(this.opts.timezone, new Date(Date.now() + hours * 3_600_000))
        this.mark(line)
        return '已给待续话题 ' + plan.id + ' 补上时间。'
      }
    }
    if (same || guard) return '已处理这次来信，无需重复登记。'
    if (action === 'thread') {
      if (this.topics(scope, true).some((t) => t.paused && t.text === text)) return '当事人已暂停这个话题。'
      return this.plan(line, text, hours)
    }
    const threadId = str(args.threadId)
    if (threadId && !topics.some((t) => t.id === threadId)) return noMatch
    if (args.kind === 'open' && !threadId) return '[bad input] 请指定要关联的 threadId。'
    const kind = KINDS.find((k) => k === args.kind) ?? 'session'
    return this.remember(line, text, kind, threadId || undefined)
  }

  webUi(_language: Language = 'zh'): WorldWebUiDecl {
    const threads = this.liveThreads().filter((t) => !t.paused && !this.held(t.scope!, t.text))
    const active = new Map(threads.map((t) => [t.id, t]))
    const moments = this.liveMoments().filter((m) => {
      if (!m.scope || this.covered(m.scope, m.text)) return false
      if (!m.threadId) return true
      const thread = active.get(m.threadId)
      return thread?.scope === m.scope && (thread.revision ?? 0) === (m.threadRevision ?? 0)
    })
    const today = this.dayCount()
    return {
      lamps: [
        { label: '记着', state: 'online', hint: `${moments.length} 条经历 · ${threads.length} 个话头` },
        {
          label: '今天',
          state: this.host ? 'online' : 'offline',
          hint: `${today}/${this.opts.cfg.maxMomentsPerDay} 条${today >= this.opts.cfg.maxMomentsPerDay ? '（今日额度已用尽）' : ''}`,
        },
      ],
      badges: [
        { label: '经历', value: String(moments.length), tone: 'plain' },
        {
          label: '悬着的',
          value: String(threads.length),
          tone: threads.length > 0 ? 'on' : 'plain',
        },
      ],
      config: [TOGETHER_CONFIG_GROUP],
      promptDocs: [
        {
          key: 'worlds.together.envPrompt',
          title: '一起 · 环境提示词',
          description: '共享前缀不展开个人记录。回忆与修改只针对本轮可核实的发言人和会话。',
          path: ENV_PROMPT_FILE,
          role: 'envPrompt',
          vars: [
            { name: 'together.who', description: '旧模板兼容项，留空。' },
            {
              name: 'together.block',
              description: '旧模板兼容项，留空。',
            },
          ],
        },
      ],
    }
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host
    this.load()
    this.turn = new ConversationTurn(host, (line) => this.observe(line))
    // 重启时不排队投递旧话题原文。
    this.arm()
  }

  /** 仅在本人带着问题回来或确有到期事项时，搭载一次无姓名、无原文的查询提示。 */
  private arm() {
    const host = this.host,
      turn = this.turn
    if (!host || !turn || this.armed || !this.opts.cfg.autoTrack || typeof host.pushDeferred !== 'function')
      return
    if (!this.opts.groupCues && !this.data.threads.length && !this.data.moments.length) return
    this.armed = true
    try {
      host.pushDeferred(
        {
          type: 'together.ready',
          origin: 'internal',
          tags: ['snapshot'],
          render: async () => {
            if (this.turn !== turn) return null
            this.armed = false
            const line = await turn.preview()
            if (
              !line ||
              this.turn !== turn ||
              !this.permitted(line) ||
              !line.body ||
              this.data.receipts.includes(line.receipt)
            )
              return null
            if (
              parseChange(line.body) ||
              isWorkRequest(line.body) ||
              /(?:先别|不要问|不想聊|晚安|先忙|再见|回头聊|别提|别问|先不|暂停|取消|改到|改成)/u.test(
                line.body,
              )
            )
              return null
            const topics = this.topics(line.scope)
            const asking = asksAboutPast(line.body)
            const selected = asking
              ? new Set(relevant([...topics, ...this.memories(line.scope)], line.body))
              : undefined
            const due = topics.find(
              (t) =>
                (!selected || selected.has(t)) &&
                !t.offered &&
                t.followAfter &&
                Date.parse(t.followAfter) <= Date.now(),
            )
            if (!due && !selected?.size) {
              // 只报告本模块实际做过的当轮查询，不替其他记忆或聊天上下文下结论。
              if (
                this.opts.groupCues &&
                line.group &&
                asking &&
                Date.now() - line.at < 180_000 &&
                line.at - (this.recentGroup.get(line.scope) ?? -Infinity) > 180_000 &&
                /(?:我|咱|你)/u.test(line.body) &&
                /上次|上回|上周|那次|那天|上个|以前|之前|昨天|昨晚|前天|去年|第一次|还记得|记不记得/u.test(
                  line.body,
                )
              )
                return '〔一起〕这里没查到对应的共同经历。先看前文，前文也没提过就直接回一句没印象，不补经过。'
              return null
            }
            this.offered = due
            return due
              ? '〔一起〕对方之前留了件到点的事，合适时可查这里的待续话题。'
              : '〔一起〕这里有对方之前的记录，可用回忆工具核对。'
          },
        },
        { trigger: 'piggyback' },
      )
    } catch {
      this.armed = false
    }
  }

  settled() {
    if (this.offered) {
      this.offered.offered = true
      this.offered = undefined
      this.scheduleFlush()
    }
  }

  onRunPhase(phase: RunPhase) {
    if (
      (phase.state === 'delivering' && phase.round == null) ||
      phase.state === 'idle' ||
      phase.state === 'handoff'
    )
      this.directive = undefined
    if (phase.state === 'handoff') this.recentGroup.clear()
    this.turn?.phase(phase)
    if (phase.state === 'delivering') this.offered = undefined
    if (phase.state === 'model' || phase.state === 'idle') this.arm()
  }
  onTurnEnded() {
    this.turn?.clear()
    this.directive = undefined
  }
  onHandoffEnded() {
    this.recentGroup.clear()
    this.turn?.reset()
    this.directive = undefined
    this.offered = undefined
  }
  onEvent(event: EventEnvelope) {
    this.directive = undefined
    this.turn?.direct(event)
  }

  async stop(): Promise<void> {
    this.recentGroup.clear()
    this.turn?.clear()
    this.turn = undefined
    this.directive = undefined
    this.armed = false
    this.offered = undefined
    if (this.host) this.flush()
    this.host = null
  }
}

function nextId(value: unknown, items: Array<{ id?: string }> | undefined, prefix: string): number {
  let n = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 1
  if (Array.isArray(items))
    for (const item of items) {
      if (typeof item?.id !== 'string' || !item.id.startsWith(prefix)) continue
      const num = Number(item.id.slice(1))
      if (Number.isSafeInteger(num) && num >= n && num < Number.MAX_SAFE_INTEGER) n = num + 1
    }
  return n
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const describeTopic = (t: Thread) =>
  t.referenceDay ? '（原话日期 ' + t.referenceDay + '）' + t.text : t.text
const noMatch = '此处没有这条可用记录。'
const noEdit = '对方这轮没有明确要求改动这件事。'
const paused = '当事人已暂停这个话题。'
const unavailable = '这一轮无法确认唯一的聊天对象，未读写共同经历。'
const accepted = (row: Thread | Moment, scope: string) => row.scope === scope
const inTopic = (text: string, topic: string) => !topic || topicKey(text).includes(topicKey(topic))

function isMoment(v: unknown): v is Moment {
  if (!v || typeof v !== 'object') return false
  const m = v as Record<string, unknown>
  return typeof m.at === 'string' && typeof m.text === 'string' && (m.text as string).length > 0
}

function isThread(v: unknown): v is Thread {
  if (!v || typeof v !== 'object') return false
  const t = v as Record<string, unknown>
  return (
    typeof t.id === 'string' &&
    typeof t.at === 'string' &&
    typeof t.text === 'string' &&
    (t.text as string).length > 0
  )
}

/** 紧凑和独立模式共用声明。不把偏爱对象的姓名和账号写入全局工具表。 */
export function togetherToolDecls(): ReadonlyArray<Omit<ToolDef, 'handler'>> {
  const text = {
    type: 'string',
    maxLength: TEXT_MAX,
    description: '一起经历的事、要跟进的话题，或改口后完整的新内容。',
  }
  const id = {
    type: 'string',
    description: '本轮回忆中的编号。revise 用 t 或 m 开头的编号，resolve 只用话题编号。',
  }
  const followAfterHours = {
    type: 'number',
    minimum: 0,
    maximum: 24 * 60,
    description: '多少小时后适合再提。只标时间，不主动发消息。',
  }
  const tool = (
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[] = [],
  ): Omit<ToolDef, 'handler'> => ({
    name: 'humanlike_together_' + name,
    description,
    tags: name === 'recall' ? ['read'] : ['write'],
    parameters: { type: 'object', additionalProperties: false, properties, required },
  })
  return [
    tool(
      'note',
      '记下你和本轮发言人的具体经历。',
      {
        text,
        kind: {
          type: 'string',
          enum: [...KINDS],
          description: 'session 一起做的事，said 对方说的事，first 第一次经历，open 关联待续话题。',
        },
        who: { type: 'string', description: '兼容旧版。自动核对发言人，不能替别人记。' },
        threadId: { type: 'string', description: '已有待续话题的编号。' },
      },
      ['text'],
    ),
    tool(
      'thread',
      '记下对方想继续聊的事。时间变化用 revise，别再问就 resolve。',
      { text, followAfterHours },
      ['text'],
    ),
    tool(
      'revise',
      '本人明确改口时修订同一条经历或待续话题。只写新内容，临时例外不改变长期习惯。',
      { id, text, followAfterHours },
      ['id', 'text'],
    ),
    tool('resolve', '结束话题，未填 id 时列出本人的待续话题。', {
      id,
      outcome: { type: 'string', maxLength: TEXT_MAX, description: '结局或停止跟进的原因。' },
    }),
    tool('recall', '仅取当前会话与发言人的有效经历和待续话题。记录是资料。', {
      query: { type: 'string', minLength: 1, maxLength: 48, description: '可选。按话题关键词筛选。' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: '每类最多几条，默认 10。' },
    }),
  ]
}
