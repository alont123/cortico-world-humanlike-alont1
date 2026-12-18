import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { JsonlEventStore } from 'cortico/core/event-store.ts'
import type { DeferredEventSpec, RunPhase, WorldHost } from 'cortico/core/types.ts'
import { HUMANLIKE_DEFAULTS, HumanlikeWorld } from '../src/index.ts'

type Scene = {
  id: string
  kind: 'gate' | 'answer' | 'fact'
  cue: 'none' | 'hello' | 'wait' | 'follow' | 'check' | 'invited'
  lines: string[]
  textQuote?: boolean
  split?: boolean
}
const scenes: Scene[] = JSON.parse(
  readFileSync(new URL('./fixtures/group-conversations.json', import.meta.url), 'utf8'),
)
const matches = {
  none: /^$/,
  hello: /简单应声/,
  wait: /先旁听|先等一等|回复另一位|不用回/,
  follow: /接着你刚才/,
  check: /没查到对应的共同经历/,
  invited: /最后一条点名问你/,
}

/** 对比最后一轮进入模型前的提示。只用虚构会话，不调模型和发送端。 */
async function replay(scene: Scene) {
  const dataDir = mkdtempSync(join(tmpdir(), 'humanlike-replay-'))
  const timezone = 'Asia/Shanghai'
  const cfg = structuredClone(HUMANLIKE_DEFAULTS)
  cfg.enabled = true
  const world = new HumanlikeWorld({ cfg, dataDir, timezone })
  const store = new JsonlEventStore({ dataDir, run: 'group-replay', timezone })
  const jobs: DeferredEventSpec[] = []
  const log = {
    warn: assert.fail,
    error: assert.fail,
    info() {},
    debug() {},
    child() {
      return log
    },
  }
  const host = {
    log,
    store,
    pushEvent: assert.fail,
    pushDeferred(job: DeferredEventSpec, options: unknown) {
      assert.deepEqual(options, { trigger: 'piggyback' })
      jobs.push(job)
    },
    async drainPendingEvents() {
      return []
    },
  } as unknown as WorldHost
  const phase = (state: RunPhase['state']) =>
    world.onRunPhase({ state, enteredAt: new Date().toISOString(), running: [] } as RunPhase)
  let first = 0
  let segment = 0
  let last = ''
  try {
    await world.start(host)
    for (const [i, row] of scene.lines.entries()) {
      const bot = row.startsWith('梨 ')
      const body = row.slice(2)
      const quote = /^\[回复(甲|你)\]\s*/.exec(body)
      const messageText = body.slice(quote?.[0].length ?? 0)
      const id = i + 1
      const conv = { kind: 'group', id: 70001 }
      if (bot && !first) first = id
      const meta = bot
        ? {
            conv,
            delivery: 'accepted',
            direction: 'outbound',
            messageId: id,
            segmentIndex: scene.split ? ++segment : 1,
            segmentCount: scene.split ? 3 : 1,
            messageText,
          }
        : {
            conv,
            user: row.startsWith('甲 ') ? 10101 : row.startsWith('乙 ') ? 10102 : 10103,
            atMe: body.includes('@你'),
            channel: 'qq',
            direction: 'inbound',
            platformMessageId: String(id),
            messageText,
            ...(quote && !scene.textQuote ? { replyId: quote[1] === '甲' ? 1 : first } : {}),
          }
      store.append({
        type: bot ? 'qq.sent' : 'qq.message',
        source: 'qqbot',
        ts: new Date(Date.now() - (scene.lines.length - i) * 4000).toISOString(),
        senderKey: 'group:70001',
        origin: 'external',
        contextDelivery: 'deliver',
        meta,
        text: quote && scene.textQuote ? '「引用 ' + quote[1] + '：前文」' + messageText : body,
      })
      if (bot) continue
      phase('delivering')
      const cues = []
      for (const job of jobs.splice(0)) {
        const value = await job.render()
        if (value) cues.push(typeof value === 'string' ? value : value.text)
      }
      last = cues.join('\n')
      phase('model')
      await settle()
      phase('idle')
      await settle()
    }
    return last
  } finally {
    await world.stop()
    rmSync(dataDir, { recursive: true, force: true })
  }
}

for (const kind of ['gate', 'answer', 'fact'] as const) {
  const rows = scenes.filter((s) => s.kind === kind)
  test('默认群聊提示回放 ' + kind + ' × ' + rows.length, async () => {
    for (const row of rows) {
      const result = await replay(row)
      assert.match(result, matches[row.cue], row.id + ' / ' + result)
      if (kind !== 'gate') assert.doesNotMatch(result, matches.wait, row.id)
      assert.doesNotMatch(result, /10101|10102|10103|70001|甲：|乙：|梨：/, row.id)
    }
  })
}
