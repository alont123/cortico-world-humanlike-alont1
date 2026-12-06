import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { AgencyEngine } from '../src/agency.ts'
import { VOICE_DEFAULTS } from '../src/modules/voice/config.ts'
import { adaptEvent, ingestMessages } from '../src/modules/voice/learn.ts'
import { VoiceWorld } from '../src/modules/voice/world.ts'

function scratch(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'humanlike-agency-voice-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('AgencyEngine activeSceneMode 与群聊冷场计数重置', (t) => {
  const dir = scratch(t)
  let now = 1_000_000
  const agency = new AgencyEngine(dir, () => now)
  assert.equal(agency.activeSceneMode(), 'private')

  agency.touchChannel('qq-official.group:12345', '大家好')
  assert.equal(agency.activeSceneMode(), 'group')
  agency.recordOutboundRound(true)
  assert.equal(agency.isGroupCold(2), false)
  agency.recordOutboundRound(true)
  assert.equal(agency.isGroupCold(2), true)

  now += 5000
  agency.touchChannel('qq-official.group:12345', '有人吗')
  assert.equal(agency.isGroupCold(2), false)

  agency.touchChannel('qq-official.c2c:111', '帮我看下 PR #1 的 typecheck 报错')
  assert.equal(agency.activeSceneMode(), 'work')
})

test('0.8.0 AgencyEngine 隔夜情绪余温跨日注入且用过一次即消', (t) => {
  const dir = scratch(t)
  let now = Date.parse('2026-12-06T22:30:00+08:00')
  const agency = new AgencyEngine(dir, () => now, 'Asia/Shanghai')
  agency.recordOvernightEcho('挺开心：今天群里大家一起吃瓜')
  // 当天不会提前消耗隔夜余温
  assert.equal(agency.toPromptSection(), '')

  // 跨到第二天早上首次拼装注入一次
  now = Date.parse('2026-12-07T08:15:00+08:00')
  const sec1 = agency.toPromptSection()
  assert.ok(sec1.includes('昨晚还留着的一点余温'))
  assert.ok(sec1.includes('今天群里大家一起吃瓜'))

  // 用过即消，第二次不再重复注入
  const sec2 = agency.toPromptSection()
  assert.equal(sec2, '')
})

test('0.8.0 VoiceWorld 分群独立口风卡优先于通用 group 卡并平滑回退', (t) => {
  const dir = scratch(t)
  let active = 'qq-official.group:11111'
  const vw = new VoiceWorld({
    dataDir: dir,
    timezone: 'Asia/Shanghai',
    cfg: {
      ...VOICE_DEFAULTS,
      promptScenes: 'group',
      learn: { ...VOICE_DEFAULTS.learn, enabled: true, minMessages: 5 },
    },
    activeChannel: () => active,
  })
  const learn = (vw as unknown as { data: { learn: Parameters<typeof ingestMessages>[0] } }).data.learn
  const baseTs = Date.parse('2026-12-06T10:00:00+08:00')

  // 给通用 group 灌入 5 条（含群 22222），给群 11111 单独灌入 5 条超短句
  const msgs = []
  for (let i = 0; i < 5; i += 1) {
    const m = adaptEvent({
      cursor: i + 1,
      ts: new Date(baseTs + i * 1000).toISOString(),
      type: 'qq-official.message',
      source: 'qq-official',
      origin: 'external',
      text: `测试短句${i}`,
      senderKey: 'qq-official.group:11111',
      meta: { target: { kind: 'group', id: '11111' }, sender: { openid: `u${i}` } },
    }, { sources: [] })
    assert.ok(m)
    msgs.push(m)
  }
  ingestMessages(learn, msgs, {
    timezone: 'Asia/Shanghai',
    now: baseTs + 10_000,
    sources: [],
    speakerCap: 50,
    bufferCap: 50,
  })

  // 活跃在群 11111 时优先输出 group:11111 专属口风卡
  const v1 = vw.envPromptVars()
  assert.ok(v1['voice.summary']?.includes('group:11111 口风卡'))

  // 切换到未攒够独立数据的群 99999 时，平滑回退到通用 group 口风卡
  active = 'qq-official.group:99999'
  const v2 = vw.envPromptVars()
  assert.ok(v2['voice.summary']?.includes('[group 口风卡'))
})
