/** 只保存说停的话题和时间，不保存拒绝的原因与上下文。 */
export interface TopicPause {
  scope: string
  topic: string
  at: number
  released?: boolean
}

/** 同一个关键词即使夹空格、标点，或用不同大小写，也视作同一话题。 */
export function topicKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{Z}\p{Cf}]/gu, '')
}

export function loadPauses(value: unknown): TopicPause[] {
  if (!Array.isArray(value)) return []
  const rows: TopicPause[] = []
  for (const item of value) {
    if (
      !item ||
      typeof item.scope !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(item.scope) ||
      typeof item.topic !== 'string' ||
      !Number.isFinite(item.at)
    )
      continue
    const topic = topicKey(item.topic)
    if (!topic || topic.length > 72) continue
    rows.push({ scope: item.scope, topic, at: item.at, ...(item.released === true ? { released: true } : {}) })
  }
  return rows
}

export function topicPaused(pauses: TopicPause[], scope: string, text: string) {
  if (!pauses.length) return false
  const key = topicKey(text)
  return pauses.some((p) => p.scope === scope && !p.released && key.includes(p.topic))
}

/** 恢复也要留下时间，迟到的旧指令不能再次改变这个人的选择。 */
export function setPause(pauses: TopicPause[], scope: string, topic: string, at: number, pause: boolean) {
  const key = topicKey(topic)
  if (!key || key.length > 72) return false
  const old = pauses.find((p) => p.scope === scope && p.topic === key)
  if (old && old.at > at) return false
  if (old) {
    old.at = at
    old.released = !pause
  } else {
    pauses.push({ scope, topic: key, at, ...(!pause ? { released: true } : {}) })
  }
  return true
}
