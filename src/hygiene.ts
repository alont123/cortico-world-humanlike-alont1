import type { OutputTap } from 'cortico/core/types.ts'

export interface HygieneDeps {
  isRpBoostOn: () => boolean
  sceneMode: () => 'group' | 'work' | 'private'
  isGroupCold: (threshold?: number) => boolean
  hasCopiedSample: (reply: string) => boolean
  recordOutboundRound: (hasText: boolean) => void
  onFootprint?: (kind: 'qzone' | 'file' | 'sticker' | 'draw', summary: string) => void
}

/** 零成本输出表达卫生哨兵：检测 AI 腔、前摇、无实体免责声明、网文旁白与句尾书面句号。 */
export function detectAiCliche(latest: string, opts: { rpOn: boolean; workMode: boolean }): string {
  if (!latest) return ''
  if (/(?:这句|这条|这话|这波|那句|算)我认|我记住了|记下了|我收下了|翻过去了|你自己掂量|这格|那格|现读|对账|名册/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句滑出了生硬的「判词/账本腔」，下一句直接换成日常口语（比如“行吧算你赢”“懂了”“懒得掰扯”），顺着当下感受说。'
  }
  if (/排面拉满|瞬间破功|画风破功|直接拿捏|狠狠拿捏|属于是|懂的都懂|建议直接|情绪价值拉满/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带出了刻意玩梗的「网感豆味」，下一句收回到松弛自然的日常口语。'
  }
  if (/(?:这?不是.{1,12}而是|不仅.{1,12}更|一方面.{1,15}另一方面|稳稳(?:地)?接住|赋能|闭环|底层逻辑|显著提升|无缝|希望对你有帮助|如果您想|需要我.{0,8}吗|未来可期|温柔以待)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带出了「对称套路/客服大词腔」，下一句直接用大白话说重点，想到啥说啥。'
  }
  if (/^(?:我回你一句短的|简单说|直说吧|重说|那我也认真说)[:：。]/.test(latest) || /(?:你教我，我记着|学到了，记下)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带了说话前摇或表演式表态，下一句直接开口说内容，别预告自己怎么说话。'
  }
  if (/(?:我没手没|给不了你.{0,8}人|没有实体|只是一段代码|只是个AI|这点我得老实讲)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句滑出了「无实体/AI 自我免责声明」，下一句顺着正常聊天的情绪接住或俏皮带过，别突然严肃做哲学式自我剖析。'
  }
  if (/^(?:……|\.{3})我.{1,8}[了]。|我愣了|顿了三秒/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带了「网文心理旁白腔」，下一句直接像发微信一样说出口语反应，别写内心独白。'
  }
  if (!opts.workMode && /\b(?:overnight|actually|basically|anyway|literally)\b/i.test(latest)) {
    return '## 腔调纠偏（动态检测）\n日常聊天不用夹杂英文普通副词，下一句直接用顺口的中文说。'
  }
  if (!opts.workMode && /(?:^|\n)\s*(?:1\.|①|第一[，,、]|首先[，,、])/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n日常聊天不用列「1. / 首先」的序号清单，下一句直接用普通口语连着说。'
  }
  if (!opts.workMode && /(?:我理解你的感受|非常抱歉|谢谢你的夸奖|有什么(?:我可以|需要我)帮|不管怎样[，,]|总而言之|总的来说)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带出了生硬的「AI 客服/总结腔」，下一句直接说真实想法，说完就停。'
  }
  const dashCount = (latest.match(/——/g) ?? []).length
  if (dashCount >= 2 || (opts.rpOn && /(?:[（(][^）)]{2,18}[）)]|\*[^*]{2,18}\*)$/.test(latest))) {
    return '## 腔调纠偏（动态检测）\n上一句用了破折号或括号动作，下一句直接用普通口语表达，不用破折号和括号。'
  }
  if (opts.rpOn && /\n/.test(latest)) {
    return '## 节奏纠偏（动态检测）\n上一句换行拆段了，下一句压回同一行短口语，不敲回车分段。'
  }
  if (opts.rpOn && !opts.workMode && /。$/.test(latest) && latest.length <= 60) {
    return '## 节奏纠偏（动态检测）\n日常聊天句尾少敲书面句号，像平时发微信一样说完直接发出去就行。'
  }
  return ''
}

/** 独立管理输出监听、表达纠偏与复读/AI 腔统计，与 World 总装生命周期解耦。 */
export class OutputHygiene {
  private readonly recentReplies: string[] = []
  private roundTextBuf = ''
  private plainTextStreak = 0
  private _aiClicheHits = 0
  private lastRoundUsedReadTool = false

  constructor(private readonly deps: HygieneDeps) {}

  get aiClicheHits(): number {
    return this._aiClicheHits
  }

  styleFatigueHint(): string {
    const latest = this.recentReplies[this.recentReplies.length - 1] ?? ''
    const rpOn = this.deps.isRpBoostOn()
    const mode = this.deps.sceneMode()
    const clicheHint = detectAiCliche(latest, { rpOn, workMode: mode === 'work' })
    if (clicheHint) return clicheHint
    if (this.lastRoundUsedReadTool && /(?:根据(?:查询|读取|搜索|返回)结果|已为您(?:查询|读取|发送)|查询到以下|工具返回|文件内容如下|结果显示)/.test(latest)) {
      return '## 腔调纠偏（动态检测）\n上一句刚查完工具就照着回执念说明书了，下一句把查到的事用自己平常说话的口气转述，别报「根据查询结果」。'
    }
    if (this.deps.hasCopiedSample(latest)) {
      return '## 腔调纠偏（动态检测）\n上一句和参考例句太接近了，按那种自然节奏用自己的话重新接，别直接套原句。'
    }
    if (this.deps.isGroupCold(2)) {
      return '## 群聊收敛（动态检测）\n刚才在群里连着接话但没人继续聊，接下来没被 @ 或没特别顺口的梗就先安静看戏，别刷屏。'
    }
    if (this.plainTextStreak >= 6) {
      return '## 节奏微调（表情包节律）\n已经连续几轮纯文字了，如果当前语境合拍且情绪到位，可以顺手丢个贴脸的表情包；不合适就继续纯文字，别硬塞。'
    }
    const qThreshold = (rpOn || mode === 'group') ? 2 : 3
    if (this.recentReplies.length >= qThreshold) {
      const lastQ = this.recentReplies.slice(-qThreshold)
      if (lastQ.every((s) => /[?？]$/.test(s))) {
        return '## 节奏微调（动态防复读）\n刚才连着几句都在用反问句结尾，下一句换个直接陈述、半句吐槽或表态，说完就停，别再追问。'
      }
    }
    if (this.recentReplies.length >= 3) {
      const last3 = this.recentReplies.slice(-3)
      const heads = last3.map((s) => s.slice(0, 2))
      if (heads[0] && heads[0].length === 2 && heads[0] === heads[1] && heads[1] === heads[2]) {
        return `## 节奏微调（动态防复读）\n刚才连着几句都用「${heads[0]}」开头，下一句换个起手词，别卡在同一个句式里。`
      }
    }
    return ''
  }

  createOutputTap(delegate?: OutputTap): OutputTap {
    let roundUsedSticker = false
    let roundSawDelta = false
    let roundCalledReadTool = false
    return {
      onEvent: (event) => {
        delegate?.onEvent(event)
        const ev = event as {
          type?: string
          text?: unknown
          delta?: unknown
          name?: unknown
          toolName?: unknown
          item?: { type?: string; status?: string; name?: unknown; arguments?: unknown; content?: Array<{ text?: unknown }> }
        }
        if (ev.type === 'tool_call') {
          const toolName = typeof ev.name === 'string' ? ev.name : typeof ev.toolName === 'string' ? ev.toolName : ''
          if (toolName.toLowerCase().includes('sticker')) roundUsedSticker = true
          else if (toolName && !/(?:^|_)send(?:_|$)|reply/i.test(toolName)) roundCalledReadTool = true
        }
        if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string' && ev.delta) {
          roundSawDelta = true
          this.roundTextBuf += ev.delta
        }
        if (ev.type === 'response.output_item.done' && ev.item) {
          if (ev.item.type === 'function_call' && (ev.item.status === undefined || ev.item.status === 'completed')) {
            const name = typeof ev.item.name === 'string' ? ev.item.name : ''
            if (name.toLowerCase().includes('sticker')) roundUsedSticker = true
            else if (name && !/(?:^|_)send(?:_|$)|reply/i.test(name)) roundCalledReadTool = true
            emitFootprintIfMatched(name, this.deps.onFootprint)
            if (/(?:^|_)send(?:_|$)|reply/i.test(name) && typeof ev.item.arguments === 'string') {
              try {
                const parsed = JSON.parse(ev.item.arguments) as Record<string, unknown>
                const sent = typeof parsed.text === 'string'
                  ? parsed.text
                  : typeof parsed.message === 'string'
                    ? parsed.message
                    : typeof parsed.content === 'string'
                      ? parsed.content
                      : ''
                if (sent) this.roundTextBuf += (this.roundTextBuf ? '\n' : '') + sent
              } catch { /* ignore malformed json */ }
            }
          } else if (ev.item.type === 'message' && !roundSawDelta && Array.isArray(ev.item.content)) {
            const txt = ev.item.content.map((c) => (typeof c.text === 'string' ? c.text : '')).join('')
            if (txt) this.roundTextBuf += (this.roundTextBuf ? '\n' : '') + txt
          }
        }
        if (ev.type === 'text' || ev.type === 'text_delta' || ev.type === 'content') {
          const chunk = typeof ev.text === 'string' ? ev.text : typeof ev.delta === 'string' ? ev.delta : ''
          if (chunk) {
            if (ev.type === 'text_delta') roundSawDelta = true
            this.roundTextBuf += chunk
          }
        }
      },
      externalizes: (event) => delegate?.externalizes?.(event) ?? false,
      onRoundEnd: () => {
        delegate?.onRoundEnd?.()
        const raw = this.roundTextBuf.trim()
        const cleaned = raw.replace(/\s+/g, ' ').trim()
        const usedSticker = roundUsedSticker || raw.includes('[表情包:')
        this.roundTextBuf = ''
        roundUsedSticker = false
        roundSawDelta = false
        this.lastRoundUsedReadTool = roundCalledReadTool
        roundCalledReadTool = false
        if (usedSticker) {
          this.plainTextStreak = 0
        } else if (cleaned.length >= 2) {
          this.plainTextStreak += 1
        }
        if (cleaned.length >= 2) {
          this.deps.recordOutboundRound(true)
          const stored = raw.includes('\n') ? raw.slice(0, 80) : cleaned.slice(0, 80)
          if (detectAiCliche(stored, { rpOn: this.deps.isRpBoostOn(), workMode: this.deps.sceneMode() === 'work' })) {
            this._aiClicheHits += 1
          }
          this.recentReplies.push(stored)
          if (this.recentReplies.length > 5) this.recentReplies.shift()
        }
      },
      onAbort: (reason) => {
        delegate?.onAbort?.(reason)
        this.roundTextBuf = ''
        roundUsedSticker = false
        roundSawDelta = false
        this.lastRoundUsedReadTool = roundCalledReadTool
        roundCalledReadTool = false
      },
    }
  }
}

function emitFootprintIfMatched(
  toolName: string,
  emit?: (kind: 'qzone' | 'file' | 'sticker' | 'draw', summary: string) => void,
): void {
  if (!emit || !toolName) return
  const low = toolName.toLowerCase()
  if (low.includes('qzone_post')) emit('qzone', '刚发了一条 QQ 空间说说')
  else if (low.includes('read_file')) emit('file', '刚读过一份 QQ 文件')
  else if (low.includes('send_file')) emit('file', '刚给别人发了份 QQ 文件')
  else if (low.includes('sticker_save')) emit('sticker', '刚收藏了张新表情包')
  else if (low.includes('draw')) emit('draw', '刚画了张图')
}
