import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import type { DeferredEventSpec, EventEnvelope, RunPhase, WorldHost } from 'cortico/core/types.ts'
import { JsonlEventStore } from 'cortico/core/event-store.ts'
import { groupEvent, groupHint, recordGroup } from '../src/group-chat.ts'
import { RoomSense } from '../src/room.ts'
import { HUMANLIKE_DEFAULTS } from '../src/config.ts'
import { HumanlikeWorld } from '../src/world.ts'
import { active } from '../src/scenes.ts'

const group = 'group:70001'
const conv = { kind: 'group', id: 70001 }
const timezone = 'Asia/Shanghai'
const time = Date.now() - 40_000
const e = (i: number, text: string, patch: Partial<EventEnvelope> = {}): EventEnvelope => ({
  origin: 'external',
  source: 'qqbot',
  type: 'qq.message',
  cursor: i,
  run: 'iso',
  contextDelivery: 'deliver',
  ts: new Date(time + i * 1000).toISOString(),
  senderKey: group,
  text,
  meta: {
    conv,
    user: 10101 + (i % 2),
    platformMessageId: String(i),
    messageText: text,
    direction: 'inbound',
    atMe: false,
  },
  ...patch,
})
function received(i: number, text: string, meta: Record<string, unknown> = {}) {
  const msg = e(i, text)
  return { ...msg, meta: { ...msg.meta, ...meta } }
}
const sent = (i: number, meta: Record<string, unknown> = {}) =>
  e(i, '已受理', {
    type: 'qq.sent',
    meta: { conv, direction: 'outbound', delivery: 'accepted', messageId: i, segmentIndex: 1, ...meta },
  })
const native = (i: number) =>
  e(i, '不能复制这条回执', {
    type: 'qq.self',
    source: 'qq',
    senderKey: '99001',
    contextDelivery: 'archive-only',
    meta: { user_id: 99001, conv, message_id: i },
  })
const chat = (i: number) =>
  e(i, ['到东门了吗', '还差一站', '我在奶茶店', '看见店招了', '白外套吗', '对，我过去'][i % 6])
const pair = Array.from({ length: 6 }, (_, i) => chat(i + 1))
const hint = (batch: EventEnvelope[], past: EventEnvelope[] = []) => groupHint(batch, () => past)
const tally = (events: EventEnvelope[]) => {
  const room = new RoomSense()
  for (const event of events) {
    const g = groupEvent(event)
    if (g) recordGroup(room, g)
  }
  return room.snapshot(group)
}

test('两个群友六句互聊有当轮提示，旧 @ 不替这一轮做决定，提示不抄原文或身份', () => {
  const tip = hint(pair)
  assert.match(tip!, /两个人.*旁听/)
  assert.doesNotMatch(tip!, /70001|1010|白外套|奶茶店/)
  assert.equal(hint(pair.slice(0, 5)), null)
  assert.match(hint([pair[5]], pair.slice(0, 5))!, /旁听/)
  assert.match(hint(pair, [received(0, '旧点名', { atMe: true })])!, /旁听/)
  assert.equal(hint([...pair, received(7, '你来吗', { atMe: true })]), null)
  assert.equal(hint([received(1, '找你', { atMe: true }), ...pair]), null)
  assert.equal(
    hint(
      [chat(7)],
      pair.map((r) => ({ ...r, ts: new Date(time - 360000).toISOString() })),
    ),
    null,
  )
  assert.equal(
    hint(
      [chat(7)],
      pair.map((r) => ({ ...r, run: 'other' })),
    ),
    null,
  )
  assert.equal(
    hint(
      [chat(7)],
      pair.map((r) => ({ ...r, meta: { ...r.meta, selfId: 66666 } })),
    ),
    null,
  )
})

test('原生归档回执、Better 已受理、失败、重复、拆段各自计数，不能据其他群的回执劝退', () => {
  const a = tally([chat(1), chat(2), sent(3), sent(4), sent(5), sent(6)])
  const b = tally([
    e(1, '1', { source: 'qq', senderKey: '10101', meta: { conv, user_id: 10101 } }),
    e(2, '2', { source: 'qq', senderKey: '10102', meta: { conv, user_id: 10102 } }),
    native(3),
    native(4),
    native(5),
    native(6),
  ])
  for (const r of [a, b]) {
    assert.equal(r.botBubbles, 4)
    assert.equal(r.botTurns, 4)
    assert.equal(r.botRatio, 4 / 6)
  }
  const split = [1, 2, 3, 4].map((n) => sent(n + 2, { segmentIndex: n, segmentCount: 4 }))
  const c = tally([
    chat(1),
    chat(2),
    ...split,
    ...split,
    sent(9, { delivery: 'failed' }),
    sent(10, { segmentIndex: 0 }),
    sent(11, { segmentIndex: 4, segmentCount: 2 }),
  ])
  assert.equal(c.botBubbles, 4)
  assert.equal(c.botTurns, 1)
  assert.match(hint([chat(7)], split)!, /等一等/)
  assert.equal(tally([native(1), native(1)]).botTurns, 1)
  assert.equal(
    tally([
      { ...native(1), origin: 'internal' },
      { ...native(2), senderKey: '12222' },
      { ...sent(3), contextDelivery: 'archive-only' },
      sent(4, { conv: { kind: 'group', id: 123 } }),
    ]).botTurns,
    0,
  )
  assert.equal(hint([chat(4)], [native(1), native(2)]), null)
  assert.equal(hint([chat(4)], [sent(1, { delivery: 'failed' }), sent(2)]), null)
})

test('群友聊得正密时转向角色提问，只在当前点名明确且只有这一句时提醒', () => {
  const call = (text: string, meta = {}) => received(7, text, { atMe: true, ...meta })
  const question = call('@阿梨 你推荐哪款？')
  const expected = /最后一条点名问你/
  assert.match(hint([question], pair)!, expected)
  assert.match(hint([call('帮我选个颜色呗')], pair.slice(0, 5))!, expected)
  assert.doesNotMatch(hint([question], pair)!, /阿梨|推荐|哪款|70001|1010/)
  assert.equal(tally([...pair, question]).recentlyMentioned, true)
  assert.equal(hint([question], pair.slice(0, 4)), null)
  assert.equal(hint([question], [...pair, sent(6)]), null)
  assert.equal(hint([question], pair.map((r) => ({ ...r, run: 'other' }))), null)
  assert.equal(hint([question], pair.map((r) => ({ ...r, ts: new Date(time - 190_000).toISOString() }))), null)
  assert.equal(hint([question], pair.map((r) => received(r.cursor, '一个人', { user: 10101 }))), null)
  for (const msg of [
    call('谢啦'),
    call('你不用回消息吗？'),
    call('上次咱俩吃的哪家？'),
    call('@你 @其他人 怎么看？'),
    call('怎么写？', { quote: true }),
    call('怎么写？', { replyId: 1 }),
    received(7, '@你 你推荐哪款？'),
  ])
    assert.equal(hint([msg], pair), null, msg.text)
  assert.match(hint([call('@你 不用回')], pair)!, /不用回/)
  assert.equal(hint([question, chat(8)], pair), null)
  assert.equal(hint([pair[5], question], pair.slice(0, 5)), null)
})

test('点名、引用本人和连续追问放行，旁人接话保留未回应计数', () => {
  const past = [chat(1), sent(2), sent(3)]
  assert.equal(tally([...past, chat(4)]).unansweredTurns, 2)
  assert.equal(tally([...past, received(4, '在吗', { atMe: true })]).unansweredTurns, 0)
  for (const msg of [
    received(4, '回复本人', { replyId: 2 }),
    received(4, '咱们呢', { atMe: true }),
    received(4, '新问题', { replyToMe: true }),
    received(4, '继续说', { user: 10102 }),
    received(4, '不明确', { replyId: 77777 }),
  ])
    assert.equal(hint([msg], past), null)
  assert.match(hint([received(4, '那下一步呢', { user: 10102 })], past)!, /接着你刚才/)
  assert.match(hint([received(4, '再发一下', { replyId: 2 })], past)!, /接着你刚才/)
  assert.match(hint([received(4, '再发一下', { replyId: 1 })], past)!, /另一位/)
  assert.equal(hint([received(4, '别再发了好吗？', { replyId: 2 })], past), null)
  assert.equal(hint([received(4, '再发一下', { replyId: 777 })], past), null)
  assert.match(hint([received(4, '接甲的话', { replyId: 1 })], past)!, /回复另一位/)
  assert.match(hint([chat(4)], past)!, /先等一等/)
  const quoted = received(4, '新问题')
  quoted.text = '「引用 某人：来吗」 新问题'
  assert.equal(hint([quoted], past), null)
  for (const body of ['[回复#2] 说下去', '@小明(你) 说下去']) {
    const msg = e(4, '#4 [群「例」 09:00] 甲(10101): ' + body, {
      source: 'qq',
      senderKey: '10101',
      meta: { conv, user_id: 10101, message_id: 4, sender_name: '甲' },
    })
    assert.equal(hint([msg], [native(2), native(3)]), null)
  }
})

test('混群、混私聊、内部任务、撤回、重复历史和跨平台同号均不带出建议', () => {
  const other = e(7, '别的群', {
    senderKey: 'group:70002',
    meta: { conv: { kind: 'group', id: 70002 }, user: 99991 },
  })
  for (const foreign of [
    other,
    e(7, '私聊', { senderKey: 'private:10102', meta: { user: 10102 } }),
    e(7, '任务', { origin: 'internal', type: 'mind.due' }),
    e(7, '撤回', { type: 'qq.recall' }),
    e(7, '同号异端', { source: 'qq', senderKey: '10101', meta: { user_id: 10101, conv } }),
  ]) {
    assert.equal(hint([...pair, foreign]), null)
  }
  assert.equal(hint(pair.map((x) => ({ ...x, contextDelivery: 'archive-only' }))), null)
  assert.equal(hint([...pair.slice(0, 5), pair[0]]), null)
  assert.equal(hint(pair, pair), null)
  assert.equal(hint([chat(7)], [...pair, e(6, '撤回', { type: 'qq.recall' })]), null)
  assert.equal(hint([{ ...chat(6), ephemeral: true }], pair), null)
  assert.equal(hint([chat(7)], [...pair.slice(0, 4), other]), null)
})

test('Final 同群聚合、非 QQ 结构化群来信可用，私聊信封不按正文猜收件人', () => {
  const messages = pair.map((msg) => ({
    user: msg.meta?.user,
    conv: group,
    platformMessageId: String(msg.cursor),
    atMe: false,
  }))
  const final = (list: typeof messages) =>
    e(7, '群历史 @你 仅供参考', {
      meta: { conv: group, batch: true, batchCount: list.length, messages: list },
    })
  assert.match(hint([final(messages)])!, /旁听/)
  assert.equal(hint([final([...messages.slice(0, 5), { ...messages[5], atMe: true }])]), null)
  const alt = pair.map((m) => ({
    ...m,
    source: 'example',
    type: 'chat.message',
    senderKey: 'channel:demo',
    meta: { senderId: 'm' + (m.cursor % 2) },
  }))
  assert.match(hint(alt)!, /旁听/)
  assert.equal(hint(alt.map((x) => ({ ...x, senderKey: 'private:demo' }))), null)
})

/** 模拟真实投递次序，先渲染、再归档 Persona 附注、再进模型。 */
async function mount(
  t: TestContext,
  {
    groups = true,
    preset = 'custom',
    boost = false,
  }: { groups?: boolean; preset?: 'custom' | 'roleplay' | 'light_chat'; boost?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'turn-taking-'))
  const store = new JsonlEventStore({ dataDir: dir, run: 'r-20261217-000000-0001', timezone })
  const cfg = structuredClone(HUMANLIKE_DEFAULTS)
  Object.assign(cfg, { enabled: true, modules: active([]), groupCues: groups, rpBoost: boost, preset })
  const w = new HumanlikeWorld({ cfg, dataDir: dir, timezone })
  const jobs: DeferredEventSpec[] = []
  const held: EventEnvelope[] = []
  const host = {
    log: {
      warn: assert.fail,
      child() {
        return this
      },
      info() {},
      debug() {},
    },
    store,
    pushDeferred: (job: DeferredEventSpec, opts: unknown) => {
      assert.deepEqual(opts, { trigger: 'piggyback' })
      jobs.push(job)
    },
    drainPendingEvents: async (fn: (e: EventEnvelope) => boolean) => {
      for (const e of held) assert.equal(fn(e), false)
      return []
    },
    pushEvent: assert.fail,
  } as unknown as WorldHost
  const add = (event: EventEnvelope) => {
    const { cursor, ...rest } = event
    return store.append(rest)
  }
  const phase = (state: RunPhase['state'], round?: number) =>
    w.onRunPhase({ state, round, enteredAt: new Date().toISOString(), running: [] })
  const deliver = async (items: EventEnvelope[], round?: number) => {
    for (const event of items) add(event)
    phase('delivering', round)
    const rendered = await jobs.shift()?.render()
    store.append({
      ts: new Date().toISOString(),
      origin: 'internal',
      type: 'notice',
      source: 'persona',
      text: '本轮附注',
    })
    phase('model', 1)
    await tick()
    phase('idle')
    await tick()
    return rendered
  }
  await w.start(host)
  t.after(async () => {
    await w.stop()
    rmSync(dir, { recursive: true, force: true })
  })
  return { w, store, add, deliver, held, jobs, phase }
}

test('默认启用旁听提醒，六轮分开投递时只随第六条出现，不把本群状态带进共享前缀', async (t) => {
  const { w, deliver, jobs } = await mount(t)
  for (const msg of pair.slice(0, 5)) assert.equal(await deliver([msg]), null)
  assert.match(String(await deliver(pair.slice(5))), /旁听/)
  const vars = await w.envPromptVars()
  assert.doesNotMatch(JSON.stringify(vars), /旁听|奶茶店|东门|群里此刻|本轮群聊/)
  assert.equal(vars['humanlike.rpBoost'], '')
  assert.equal(await deliver([received(7, '轮到你', { atMe: true })]), null)
  assert.equal(jobs.length, 1)
  const old = jobs.shift()!
  await w.stop()
  assert.equal(await old.render(), null)
  assert.equal(jobs.length, 0)
})

test('不把等待投递、工具中途插入、独立内部任务或已停止的回调当成本轮', async (t) => {
  const { w, deliver, held, add, phase, jobs } = await mount(t)
  for (const m of pair.slice(0, 5)) add(m)
  held.push(add(pair[5]))
  assert.equal(await deliver([]), null)
  held.length = 0
  assert.match(String(await deliver([])), /旁听/)
  assert.equal(await deliver([chat(7)], 2), null)
  assert.equal(
    await deliver([
      e(8, '新任务', {
        type: 'notice',
        source: 'persona',
        origin: 'internal',
        contextDelivery: undefined,
        senderKey: undefined,
      }),
      chat(9),
    ]),
    null,
  )
  const task = jobs.shift()!
  phase('delivering')
  const result = task.render()
  await w.stop()
  assert.equal(await result, null)
})

test('接受归档的内置 QQ 回执供统计，不重发原文，不混淆群聊、私聊与旧点名', async (t) => {
  const { w, deliver } = await mount(t)
  const incoming = e(5, '路过', { source: 'qq', senderKey: '10101', meta: { conv, user_id: 10101 } })
  const tip = String(await deliver([native(1), native(2), native(2), incoming]))
  assert.match(tip, /等一等/)
  assert.doesNotMatch(tip, /不能复制|99001|10101|70001/)
  const tool = w.tools().find((t) => t.name === 'humanlike_agency')!
  assert.match(String(await tool.handler({ action: 'room', target: group }, {} as never)), /没人接话/)
  const privateEvent = e(6, '私聊', {
    source: 'qq',
    senderKey: '10102',
    meta: { conv: { kind: 'private', id: 10102 }, user_id: 10102 },
  })
  assert.equal(await deliver([privateEvent]), null)
  assert.match(String(await tool.handler({ action: 'room', target: group }, {} as never)), /没人接话/)
})

test('旁听关闭、轻量闲聊、角色扮演各自遵守有效开关，语感关闭仍可用群聊判断', async (t) => {
  const off = await mount(t, { groups: false })
  assert.equal(off.jobs.length, 0)
  assert.equal(await off.deliver(pair), undefined)
  const light = await mount(t, { preset: 'light_chat' })
  assert.match(String(await light.deliver(pair)), /旁听/)
  const role = await mount(t, { preset: 'roleplay' })
  assert.equal(await role.deliver(pair), null)
  const on = await mount(t, { boost: true })
  assert.match(String(await on.deliver(pair)), /旁听/)
})

test('有把握才建议旁听，提问者转向全群、一个人连发和跨账号接话都不算双人互聊', () => {
  assert.equal(hint([...pair.slice(0, 5), received(6, '群里谁能帮忙看一眼？')]), null)
  assert.equal(hint([...pair.slice(0, 5), received(6, '大家有合适的推荐吗')]), null)
  assert.equal(hint(pair.map((x, i) => received(i + 1, x.text, { user: i < 5 ? 10101 : 10102 }))), null)
  assert.equal(hint(pair.map((x, i) => received(i + 1, x.text, { user: i < 3 ? 10101 : 10102 }))), null)
  const other = pair.map((x) => ({
    ...x,
    source: 'elsewhere',
    type: 'chat.message',
    senderKey: 'channel:demo',
    meta: { senderId: 'm' + (x.cursor % 2), conv: { kind: 'private', id: 'demo' } },
  }))
  assert.equal(hint(other), null)
  assert.equal(hint(pair.map((x) => ({ ...x, meta: { ...x.meta, selfId: 10010, self_id: 10011 } }))), null)
  const old = pair.map((x) => ({
    conv: group,
    user: x.meta?.user,
    platformMessageId: x.cursor,
    ts: new Date(time - 600000).toISOString(),
  }))
  const batch = e(8, '内容', {
    meta: {
      conv: group,
      messageIds: old.map((x) => x.platformMessageId),
      batch: true,
      batchCount: 6,
      messages: old,
    },
  })
  assert.equal(hint([batch]), null)
})

test('只喊在不在时建议应声，明确免回时不鼓励报到，复合问题、引用和混合批次不被简化', () => {
  const call = (text: string) => received(10, text, { atMe: true })
  assert.match(hint([call('@阿梨 在不在')])!, /简单应声/)
  assert.match(hint([call('在嘛？')])!, /应声/)
  assert.equal(hint([received(10, '在吗')]), null)
  assert.match(hint([call('@阿梨 这条不用回，我测试一下群消息能不能发出去')])!, /不用回/)
  assert.match(hint([call('你先别接话')])!, /不用回/)
  for (const text of [
    '在吗，怎么安装这个包',
    '在吗？帮我看看',
    '我今天不用回家',
    '她说不用回',
    '不用回答上一题，告诉我下一题',
    '你不用回消息吗？',
  ])
    assert.equal(hint([call(text)]), null, text)
  assert.equal(hint([pair[0], call('在吗')]), null)
  assert.equal(hint([call('不用回'), pair[0]]), null)
  assert.equal(
    hint([received(10, '在吗', { replyId: 1 })], pair),
    '〔本轮群聊〕这句在回复另一位群友，可以让他们接着聊。',
  )
})

test('窗口过期不残留上次发言人或冷场提示，切换接入端后从同群新流重新计数', () => {
  let now = Date.now()
  const room = new RoomSense(() => now)
  room.record({ channel: group, stream: 'a', senderId: '甲' })
  room.record({ channel: group, stream: 'a', isBot: true })
  room.record({ channel: group, stream: 'a', isBot: true })
  assert.match(room.renderGroupCue(group), /没人接话/)
  now += 601000
  assert.equal(room.lastSpeakerOf(group), '')
  assert.equal(room.snapshot(group).lastSpeaker, '')
  assert.equal(room.snapshot(group).unansweredTurns, 0)
  assert.doesNotMatch(room.renderGroupCue(group), /没人接话/)
  room.record({ channel: group, stream: 'a', isBot: true })
  room.record({ channel: group, stream: 'b', senderId: '乙' })
  assert.equal(room.snapshot(group).botTurns, 0)
  assert.equal(room.lastSpeakerOf(group), '乙')
})

test('明确免回允许口语和简短测试说明，后半句有新请求时不劝停', () => {
  const ask = (body: string) => hint([received(10, '@阿梨 ' + body, { atMe: true })])
  for (const text of [
    '不用回我了', '先别回，我试试', '这条你不用回复', '这条消息不用回。', '这句就别回了',
    '不用回复这条', '先不用理我', '不用回啦，我只是在测试', '先别接话。', '不用回，我测个东西',
  ]) {
    assert.match(ask(text) ?? '', /这条不用回/, text)
    assert.equal(hint([received(10, text)]), null, '并未点名：' + text)
  }
  for (const text of [
    '这条不用回，我测试一下，另外帮我算下十二乘八', '不用回，我测试了一下发现报错了，帮我看看',
    '不用回，我试试你能否解释一下', '别回我了是什么意思？', '不用理我爸说的，告诉我结果',
    '不用回复这条工单，继续查日志', '先别回滚，继续打包', '不用回，我测试一下\n帮我翻译',
    '他说“你别回了”', '先别回家', '你不用回复吗', '试试不用回我可不可以',
  ]) assert.doesNotMatch(ask(text) ?? '', /不用回|旁听|等一等/, text)
})

test('两人互聊后转向群内公开求助，不提示旁听', () => {
  for (const text of ['群里有懂 TypeScript 的吗？', '群里哪位能帮忙看一下', '群里有人会修这个么']) {
    assert.equal(hint([received(6, text)], pair.slice(0, 5)), null, text)
  }
  assert.match(hint([received(6, '群里有你刚才发的文件。')], pair.slice(0, 5))!, /旁听/)
})
