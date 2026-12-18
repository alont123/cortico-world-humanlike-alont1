import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { HUMANLIKE_DEFAULTS } from '../src/config.ts'
import { HumanlikeWorld } from '../src/world.ts'
import { AFFINITY_DEFAULTS } from '../src/modules/affinity/config.ts'
import { AffinityWorld } from '../src/modules/affinity/world.ts'
import { LEARN_DEFAULTS, type LearnConfigSection } from '../src/modules/learn/config.ts'
import { LearnWorld, type LearnOpts, type PersonProfile } from '../src/modules/learn/world.ts'

type Tool = (args: Record<string, unknown>) => Promise<string>
type Extra = Partial<Pick<LearnOpts, 'personProfile'>>

const scratch = (t: TestContext, prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeLearn(t: TestContext, cfg: Partial<LearnConfigSection> = {}, extra: Extra = {}, dir?: string) {
  const dataDir = dir ?? scratch(t, 'humanlike-learn-')
  const build = (c: Partial<LearnConfigSection> = cfg, e: Extra = extra) => new LearnWorld({
    cfg: { ...LEARN_DEFAULTS, ...c },
    dataDir,
    timezone: 'Asia/Shanghai',
    ...e,
  } satisfies LearnOpts)
  const toolOf = (w: LearnWorld, name: string): Tool => {
    const def = w.tools().find((x) => x.name === name)
    assert.ok(def, `缺少工具 ${name}`)
    return async (args) => {
      const out = await def!.handler(args, {} as never)
      return typeof out === 'string' ? out : out.text
    }
  }
  const world = build()
  return {
    world,
    tool: (name: string) => toolOf(world, name),
    reopen: () => {
      const w = build()
      return { world: w, tool: (name: string) => toolOf(w, name) }
    },
  }
}

test('learn：canonical/source 字段落盘、recall 显示，重开后仍在', async (t) => {
  const { tool, reopen } = makeLearn(t)
  const reply = await tool('humanlike_learn_note')({
    kind: 'game',
    key: '狼人杀',
    meaning: '群里玩的推理游戏',
    usage: '天黑请闭眼',
    from: '群聊',
    canonical: 'live:game:wolf',
    source: 'https://example.com/rules',
  })
  assert.match(reply, /记住了/)
  const list = await reopen().tool('humanlike_learn_recall')({})
  assert.match(list, /正本：live:game:wolf/)
  assert.match(list, /来源：https:\/\/example\.com\/rules/)
})

test('learn：旧 learn.json（无 canonical/source）可直接读', async (t) => {
  const dir = scratch(t, 'humanlike-learn-legacy-')
  writeFileSync(join(dir, 'learn.json'), JSON.stringify({
    version: 1,
    notes: [{
      kind: 'term', key: '旧梗', meaning: '旧释义', usage: '', from: '群聊',
      at: '2026-01-01T00:00:00+08:00',
    }],
  }), 'utf8')
  const { tool } = makeLearn(t, {}, {}, dir)
  const list = await tool('humanlike_learn_recall')({})
  assert.match(list, /旧梗/)
  assert.match(list, /旧释义/)
})

test('learn：满额拒绝新 key，不静默丢最旧；更新同 key 仍可用', async (t) => {
  const { tool } = makeLearn(t, { maxNotes: 2 })
  const note = tool('humanlike_learn_note')
  const recall = tool('humanlike_learn_recall')
  await note({ kind: 'term', key: '甲', meaning: '一' })
  await note({ kind: 'term', key: '乙', meaning: '二' })
  const refused = await note({ kind: 'term', key: '丙', meaning: '三' })
  assert.match(refused, /已满/)
  assert.match(refused, /没有写入：丙/)
  const list = await recall({})
  assert.match(list, /「甲」/)
  assert.match(list, /「乙」/)
  assert.doesNotMatch(list, /「丙」/)
  const updated = await note({ kind: 'term', key: '甲', meaning: '一改' })
  assert.match(updated, /更新了/)
})

test('learn：同 key 更新保留省略的 usage/canonical/source/from', async (t) => {
  const { tool } = makeLearn(t)
  const note = tool('humanlike_learn_note')
  await note({
    kind: 'person', key: '42', meaning: '旧说法', from: '群聊',
    usage: '用于群聊', canonical: 'affinity:42', source: '截图',
  })
  await note({ kind: 'person', key: '42', meaning: '新说法' })
  const list = await tool('humanlike_learn_recall')({})
  assert.match(list, /新说法/)
  assert.doesNotMatch(list, /旧说法/)
  assert.match(list, /正本：affinity:42/)
  assert.match(list, /来源：截图/)
  assert.match(list, /用法：用于群聊/)
  assert.match(list, /（群聊 ·/)
})

test('learn：规范化 key 相同时硬拦，force 放行，模糊匹配只提示', async (t) => {
  const { tool } = makeLearn(t)
  const note = tool('humanlike_learn_note')
  await note({ kind: 'term', key: '抽象', meaning: '离谱到没法评价' })
  const blocked = await note({ kind: 'game', key: ' 抽象 ', meaning: '一个游戏' })
  assert.match(blocked, /\[duplicate\]/)
  assert.match(blocked, /抽象/)
  const forced = await note({ kind: 'game', key: ' 抽象 ', meaning: '一个游戏', force: true })
  assert.match(forced, /记住了|更新了/)
  const fuzzy = await note({ kind: 'term', key: '抽象话', meaning: '抽象的表达' })
  assert.match(fuzzy, /相近条目/)
})

test('learn：归一化保留标点差异，全角半角视为同一 key', async (t) => {
  const { tool } = makeLearn(t)
  const note = tool('humanlike_learn_note')
  await note({ kind: 'term', key: 'C++', meaning: '一门语言' })
  const sharp = await note({ kind: 'term', key: 'C#', meaning: '另一门语言' })
  assert.match(sharp, /记住了/)
  await note({ kind: 'term', key: 'ＱＱ', meaning: '即时通讯' })
  const dup = await note({ kind: 'term', key: 'QQ', meaning: '覆盖' })
  assert.match(dup, /\[duplicate\]/)
  // force 合并进归一化同名的既有条目，不并存两份；之后 recall/forget 也按同一身份找到它。
  const forced = await note({ kind: 'term', key: 'QQ', meaning: '覆盖', force: true })
  assert.match(forced, /更新了/)
  const list = await tool('humanlike_learn_recall')({ query: 'ｑｑ' })
  assert.match(list, /覆盖/)
  assert.doesNotMatch(list, /即时通讯/)
  const gone = await tool('humanlike_learn_forget')({ key: 'qq' })
  assert.match(gone, /删掉了1条/)
})

test('learn：人物笔记对照只读档案，档案已有的硬拦，补充时附正本提示', async (t) => {
  const profile: PersonProfile = { callAs: '阿明', avoid: '别提加班', tags: ['夜猫子'] }
  const { tool } = makeLearn(t, {}, { personProfile: (id) => (id === '123456' ? profile : null) })
  const note = tool('humanlike_learn_note')
  const dup = await note({ kind: 'person', key: '123456', meaning: '别提加班' })
  assert.match(dup, /\[duplicate\]/)
  assert.match(dup, /人物档案/)
  // 档案标签是「夜猫子」，短词「猫子」不该被整段子串匹配误拦。
  const short = await note({ kind: 'person', key: '123456', meaning: '猫子' })
  assert.match(short, /记住了/)
  const extra = await note({ kind: 'person', key: '123456', meaning: '最近在学吉他' })
  assert.match(extra, /已对照人物档案/)
  // 档案字段只用于本地比对，不回显给模型。
  assert.doesNotMatch(extra, /阿明|别提加班|夜猫子/)
})

test('learn：单字档案字段也做精确拦截', async (t) => {
  const { tool } = makeLearn(t, {}, { personProfile: () => ({ callAs: '哥' }) })
  const blocked = await tool('humanlike_learn_note')({ kind: 'person', key: '1', meaning: '哥' })
  assert.match(blocked, /\[duplicate\]/)
})

test('learn：forget 同 key 跨 kind 时必须指定 kind，指定错 kind 明说', async (t) => {
  const { tool } = makeLearn(t)
  const note = tool('humanlike_learn_note')
  const forget = tool('humanlike_learn_forget')
  const recall = tool('humanlike_learn_recall')
  await note({ kind: 'term', key: '老张', meaning: '一个词' })
  // 同名跨 kind 默认被硬拦；显式 force 才允许并存，模拟历史数据或用户确认的情况。
  await note({ kind: 'person', key: '老张', meaning: '一个人', force: true })
  const ambiguous = await forget({ key: '老张' })
  assert.match(ambiguous, /\[ambiguous\]/)
  assert.match(ambiguous, /kind/)
  const wrong = await forget({ key: '老张', kind: 'game' })
  assert.match(wrong, /没有 game 类/)
  const one = await forget({ key: '老张', kind: 'term' })
  assert.match(one, /删掉了1条/)
  const list = await recall({})
  assert.match(list, /一个人/)
  assert.doesNotMatch(list, /一个词/)
})

test('learn：前缀块空时零占用，有笔记后显示 N/M', async (t) => {
  const { world, tool } = makeLearn(t, { maxNotes: 1 })
  assert.equal(world.toPromptBlock(), '')
  await tool('humanlike_learn_note')({ kind: 'term', key: '甲', meaning: '一' })
  assert.match(world.toPromptBlock(), /1\/1/)
  assert.match(world.toPromptBlock(), /humanlike_learn_search/)
  assert.match(world.toPromptBlock(), /归类/)
})

function seedAffinity(dir: string) {
  const at = '2026-01-01T00:00:00+08:00'
  writeFileSync(join(dir, 'affinity.json'), JSON.stringify({
    version: 1,
    people: {
      '654321': { score: 10, msgs: 1, best: 10, firstAt: at, lastAt: at, note: '内部备注' },
      '123456': {
        score: 10, msgs: 1, best: 10, firstAt: at, lastAt: at, note: '',
        callAs: '阿明', avoid: '别提加班',
        tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      },
    },
  }), 'utf8')
}

test('affinity.personProfile：只返回公开字段，标签副本最多六项', (t) => {
  const dir = scratch(t, 'humanlike-aff-')
  seedAffinity(dir)
  const aff = new AffinityWorld({ dataDir: dir, timezone: 'Asia/Shanghai', cfg: { ...AFFINITY_DEFAULTS } })
  const p = aff.personProfile(' 123456 ')
  assert.ok(p)
  assert.deepEqual(p, { callAs: '阿明', avoid: '别提加班', tags: ['a', 'b', 'c', 'd', 'e', 'f'] })
  p.tags.splice(0, 1, 'changed')
  assert.deepEqual(aff.personProfile('123456')?.tags, ['a', 'b', 'c', 'd', 'e', 'f'])
  assert.equal(aff.personProfile('654321'), null)
  assert.equal(aff.personProfile('999999'), null)
  assert.equal(aff.personProfile('0'), null)
  // 与写入方同一套归一化：private: 前缀解析到同一份档案。
  assert.deepEqual(aff.personProfile('private:123456'), aff.personProfile('123456'))
})

test('learn：force 不能越过容量限制，删除唯一类别后可重新记入', async (t) => {
  const { tool, reopen } = makeLearn(t, { maxNotes: 1 })
  const note = tool('humanlike_learn_note')
  await note({ kind: 'term', key: '抽象', meaning: '旧释义' })
  const result = await note({ kind: 'term', key: '抽象话', meaning: '新释义', force: true })
  assert.match(result, /^\[capacity\]/)
  assert.match(result, /没有写入：抽象话/)
  const original = await reopen().tool('humanlike_learn_recall')({})
  assert.match(original, /旧释义/)
  assert.doesNotMatch(original, /新释义/)

  assert.match(await tool('humanlike_learn_forget')({ key: '抽象' }), /删掉了1条/)
  assert.match(await note({ kind: 'term', key: '抽象话', meaning: '新释义' }), /^记住了/)
  const saved = await reopen().tool('humanlike_learn_recall')({})
  assert.match(saved, /新释义/)
  assert.doesNotMatch(saved, /旧释义/)
})

test('learn：降低容量后更新条目不会淘汰已有笔记', async (t) => {
  const dir = scratch(t, 'humanlike-learn-capacity-')
  const { tool } = makeLearn(t, { maxNotes: 2 }, {}, dir)
  await tool('humanlike_learn_note')({ kind: 'term', key: '甲', meaning: '旧释义' })
  await tool('humanlike_learn_note')({ kind: 'term', key: '乙', meaning: '保留释义' })

  const reduced = makeLearn(t, { maxNotes: 1 }, {}, dir)
  assert.match(reduced.world.toPromptBlock(), /2\/1/)
  assert.match(await reduced.tool('humanlike_learn_note')({
    kind: 'term', key: '甲', meaning: '更新释义',
  }), /^更新了/)
  const saved = await reduced.reopen().tool('humanlike_learn_recall')({})
  assert.match(saved, /更新释义/)
  assert.match(saved, /保留释义/)
  assert.doesNotMatch(saved, /旧释义/)
})

test('learn：显式提供的新引用替换旧值，空白用法仍保留', async (t) => {
  const { tool, reopen } = makeLearn(t)
  const note = tool('humanlike_learn_note')
  const entry = { kind: 'term', key: '梗', meaning: '释义' }
  await note({ ...entry, canonical: '旧档案', source: '旧截图', usage: '原用法' })
  assert.match(await note({ ...entry, canonical: ' 新档案 ', source: ' 新链接 ', usage: '  ' }), /^更新了/)
  const saved = await reopen().tool('humanlike_learn_recall')({})
  assert.match(saved, /正本：新档案 · 来源：新链接/)
  assert.match(saved, /用法：原用法/)
  assert.doesNotMatch(saved, /旧档案|旧截图/)
})

test('learn：同类异写也按大小写和词中空白去重，单字不触发相近提示', async (t) => {
  const { tool, reopen } = makeLearn(t)
  const note = tool('humanlike_learn_note')
  await note({ kind: 'term', key: 'GG', meaning: '原释义' })
  assert.match(await note({ kind: 'term', key: 'g g', meaning: '不应保存' }), /^\[duplicate\]/)
  const single = await note({ kind: 'term', key: 'G', meaning: '单字母' })
  assert.match(single, /^记住了/)
  assert.doesNotMatch(single, /相近条目/)
  const saved = await reopen().tool('humanlike_learn_recall')({})
  assert.match(saved, /原释义/)
  assert.doesNotMatch(saved, /不应保存/)
})

test('learn：更新同类同名条目时不受已确认的跨类别重名影响', async (t) => {
  const { tool, reopen } = makeLearn(t, { maxNotes: 2 })
  const note = tool('humanlike_learn_note')
  await note({ kind: 'term', key: '星河', meaning: '旧用语' })
  await note({ kind: 'game', key: '星河', meaning: '同名游戏', force: true })
  assert.match(await note({ kind: 'term', key: '星河', meaning: '新用语' }), /^更新了/)
  const saved = await reopen().tool('humanlike_learn_recall')({})
  assert.match(saved, /新用语/)
  assert.match(saved, /同名游戏/)
  assert.doesNotMatch(saved, /旧用语/)
})

for (const affinity of [true, false]) {
  test(`learn：组合根在 affinity=${affinity} 时对照人物档案`, async (t) => {
    const dataDir = scratch(t, 'humanlike-learn-world-')
    const moduleDir = join(dataDir, 'humanlike')
    mkdirSync(moduleDir)
    seedAffinity(moduleDir)
    const profileFile = join(moduleDir, 'affinity.json')
    const originalProfile = readFileSync(profileFile, 'utf8')
    const world = new HumanlikeWorld({
      cfg: {
        ...HUMANLIKE_DEFAULTS,
        compactTools: false,
        modules: {
          affinity, learn: true, life: false, clock: false, together: false,
          mind: false, real: false, pulse: false, voice: false, feeling: false,
        },
      },
      dataDir,
      timezone: 'Asia/Shanghai',
    })
    const note = world.tools().find((tool) => tool.name === 'humanlike_learn_note')
    assert.ok(note)
    const entry = { kind: 'person', key: '123456', meaning: '别 提 加 班' }
    assert.match(String(await note.handler(entry, {} as never)), affinity ? /^\[duplicate\]/ : /^记住了/)
    if (affinity) {
      assert.match(String(await note.handler({ ...entry, force: true }, {} as never)), /^记住了/)
    }
    assert.equal(readFileSync(profileFile, 'utf8'), originalProfile)
  })
}

test('learn：canonical/source 可显式清空，usage 空白仍保留', async (t) => {
  const { tool } = makeLearn(t)
  const note = tool('humanlike_learn_note')
  const recall = tool('humanlike_learn_recall')
  await note({ kind: 'term', key: 'k', meaning: 'm', canonical: 'affinity:1', source: '截图', usage: '原用法' })
  await note({ kind: 'term', key: 'k', meaning: 'm2', canonical: '', source: '' })
  const list = await recall({})
  assert.doesNotMatch(list, /正本：affinity:1/)
  assert.doesNotMatch(list, /来源：截图/)
  assert.match(list, /用法：原用法/)
})

test('learn：满额时 force 更新归一化同名条目而不是拒绝', async (t) => {
  const { tool } = makeLearn(t, { maxNotes: 1 })
  const note = tool('humanlike_learn_note')
  await note({ kind: 'term', key: 'AB', meaning: '旧' })
  const forced = await note({ kind: 'term', key: 'ＡＢ', meaning: '新', force: true })
  assert.match(forced, /更新了/)
  assert.doesNotMatch(forced, /\[capacity\]/)
})

test('learn：人物档案比对也覆盖 usage', async (t) => {
  const { tool } = makeLearn(t, {}, { personProfile: (id) => (id === '123456' ? { avoid: '别提加班' } : null) })
  const viaUsage = await tool('humanlike_learn_note')({
    kind: 'person', key: '123456', meaning: '同事', usage: '别提加班',
  })
  assert.match(viaUsage, /\[duplicate\]/)
})

test('learn：force 合并归一化同名条目时保留省略字段', async (t) => {
  const { tool } = makeLearn(t)
  const note = tool('humanlike_learn_note')
  await note({
    kind: 'term', key: 'ＱＱ', meaning: '旧', usage: '原用法', from: '群聊',
    canonical: 'affinity:1', source: '截图',
  })
  assert.match(await note({ kind: 'term', key: 'QQ', meaning: '新', force: true }), /更新了/)
  const list = await tool('humanlike_learn_recall')({})
  assert.match(list, /新/)
  assert.match(list, /用法：原用法/)
  assert.match(list, /正本：affinity:1/)
  assert.match(list, /来源：截图/)
  assert.match(list, /群聊/)
})

test('learn：旧档同类异写并存时，更新和删除优先原文，匹配不唯一则报歧义', async (t) => {
  const dir = scratch(t, 'humanlike-learn-legacy-dupe-')
  writeFileSync(join(dir, 'learn.json'), JSON.stringify({
    version: 1,
    notes: [
      { kind: 'term', key: 'AB', meaning: '半角释义', usage: '', from: '旧档', at: '2026-01-01T00:00:00+08:00' },
      { kind: 'term', key: 'ＡＢ', meaning: '全角释义', usage: '', from: '旧档', at: '2026-01-01T00:00:00+08:00' },
    ],
  }), 'utf8')
  const { tool } = makeLearn(t, {}, {}, dir)
  const forget = tool('humanlike_learn_forget')
  const recall = tool('humanlike_learn_recall')
  const note = tool('humanlike_learn_note')
  const before = readFileSync(join(dir, 'learn.json'))
  assert.match(await note({ key: 'a b', kind: 'term', meaning: '改义', force: true }), /^\[ambiguous\]/)
  assert.deepEqual(readFileSync(join(dir, 'learn.json')), before)
  const amb = await forget({ key: 'a b', kind: 'term' })
  assert.match(amb, /\[ambiguous\]/)
  assert.match(amb, /2 条/)
  let list = await recall({})
  assert.match(list, /半角释义/)
  assert.match(list, /全角释义/)
  assert.match(await note({ key: 'ＡＢ', kind: 'term', meaning: '全角释义更新' }), /更新了/)
  assert.match(await recall({}), /半角释义/)
  assert.match(await forget({ key: 'AB', kind: 'term' }), /删掉了1条/)
  list = await recall({})
  assert.doesNotMatch(list, /半角释义/)
  assert.match(list, /全角释义更新/)
})

test('learn：旧档原文也重名时，强制更新和删除均不猜目标', async (t) => {
  const dir = scratch(t, 'learn-duplicate-')
  const file = join(dir, 'learn.json')
  const notes = ['甲义', '乙义'].map((meaning) => ({
    kind: 'term', key: 'AB', meaning, usage: '', from: '旧档', at: '2026-01-01',
  }))
  writeFileSync(file, JSON.stringify({ version: 1, notes }))
  const before = readFileSync(file)
  const { tool } = makeLearn(t, {}, {}, dir)
  const target = { kind: 'term', key: 'AB' }
  assert.match(await tool('humanlike_learn_forget')(target), /^\[ambiguous\]/)
  assert.match(await tool('humanlike_learn_note')({ ...target, meaning: '新义', force: true }), /^\[ambiguous\]/)
  assert.deepEqual(readFileSync(file), before)
})

test('learn：传错类别时不回退到默认类别写入或删除', async (t) => {
  const { tool } = makeLearn(t)
  const note = tool('humanlike_learn_note')
  await note({ key: '旧词', kind: 'term', meaning: '旧义' })
  const target = { key: '旧词', kind: 'typo' }
  assert.match(await note({ ...target, meaning: '改义', force: true }), /^\[bad input\]/)
  assert.match(await tool('humanlike_learn_forget')(target), /^\[bad input\]/)
  assert.match(await tool('humanlike_learn_recall')({}), /旧义/)
})

test('learn：无法落盘时新增、替换、删除均报失败，保留内存和原文件，恢复后可重试', async (t) => {
  const root = scratch(t, 'learn-failure-')
  const dir = join(root, 'data')
  const saved = join(root, 'prior')
  mkdirSync(dir)
  const { world, tool, reopen } = makeLearn(t, {}, {}, dir)
  const note = tool('humanlike_learn_note')
  await note({ kind: 'term', key: '旧词', meaning: '旧义' })
  const file = join(dir, 'learn.json')
  const before = readFileSync(file)
  const checkFailure = async (name: string, args: Record<string, unknown>) => {
    const def = world.tools().find((x) => x.name === name)
    assert.ok(def)
    const result = await def.handler(args, {} as never)
    assert.ok(typeof result !== 'string' && result.failed === true)
    assert.match(result.text, /^\[storage\]/)
    assert.ok(!result.text.includes(root))
    const current = await tool('humanlike_learn_recall')({})
    assert.match(current, /旧义/)
    assert.doesNotMatch(current, /新义|改义/)
  }
  // 用同名普通文件挡住目录路径，不依赖系统权限位。
  renameSync(dir, saved)
  try {
    writeFileSync(dir, 'occupied')
    await checkFailure('humanlike_learn_note', { kind: 'term', key: '新词', meaning: '新义' })
    await checkFailure('humanlike_learn_note', { kind: 'term', key: '旧词', meaning: '改义' })
    await checkFailure('humanlike_learn_forget', { key: '旧词' })
  } finally {
    rmSync(dir, { force: true })
    renameSync(saved, dir)
  }
  assert.deepEqual(readFileSync(file), before)
  assert.match(await note({ kind: 'term', key: '旧词', meaning: '重试成功' }), /更新了/)
  await world.stop()
  const list = await reopen().tool('humanlike_learn_recall')({})
  assert.match(list, /重试成功/)
  assert.doesNotMatch(list, /新义|改义/)
})

test('learn：停止旧实例时不把旧快照覆盖到已恢复的笔记上', async (t) => {
  const { world, reopen } = makeLearn(t)
  await reopen().tool('humanlike_learn_note')({ kind: 'term', key: '甲', meaning: '恢复的内容' })
  await world.stop()
  assert.match(await reopen().tool('humanlike_learn_recall')({}), /恢复的内容/)
})

for (const compactTools of [true, false]) {
  test(`learn：写入失败时保留失败标志，日志不记录账号、笔记和来源（compactTools=${compactTools}）`, async (t) => {
    const dataDir = scratch(t, 'learn-intent-')
    const world = new HumanlikeWorld({
      cfg: { ...HUMANLIKE_DEFAULTS, preset: 'group', compactTools },
      dataDir,
      timezone: 'Asia/Shanghai',
    })
    t.after(() => world.stop())
    const directory = join(dataDir, 'humanlike')
    // 让最终的 rename 失败，同时保留可写的日志目录。
    mkdirSync(join(directory, 'learn.json'), { recursive: true })
    const name = compactTools ? 'humanlike_learn' : 'humanlike_learn_note'
    const note = world.tools().find((tool) => tool.name === name)
    assert.ok(note)
    const entry = { kind: 'person', key: '测试账号', meaning: '示例正文', source: '示例来源' }
    const out = await note.handler(compactTools ? { action: 'note', ...entry } : entry, {} as never)
    assert.ok(typeof out !== 'string' && out.failed === true)
    assert.match(out.text, /^\[storage\]/)
    const log = readFileSync(join(directory, 'humanlike.intent-log.jsonl'), 'utf8')
    assert.doesNotMatch(log, /测试账号|示例正文|示例来源/)
    const record = JSON.parse(log)
    assert.equal(record.tool, name)
    assert.deepEqual(record.args, compactTools ? { action: 'note' } : {})
  })
}
