/**
 * Studio 前端共享样式、DOM 构造器与基础格式化工具。
 */
const STYLE_ID = 'hl-studio-style'

/** 闸门原因中文文案（与 rhythm.ts 的 reason 取值集对齐；未知原样显示）。 */
export const GATE_REASON_TEXT: Record<string, string> = {
  'allowed': '放行',
  'hushed': '先别吵中',
  'resume-cooldown': '重启冷却',
  'quiet-hours': '安静时段',
  'daily-limit': '今日额度',
  'pending-response': '等你回应',
  'silence': '记了一次沉默',
  'silence-decay': '沉默停推',
  'low-energy': '精力不足',
  'minimum-gap': '间隔不够',
  'hush-on': '开启先别吵',
  'hush-off': '恢复提醒',
  'feedback-accept': '反馈：接受',
  'feedback-decline': '反馈：婉拒',
}

/** ts（ISO 串）→ 本地 HH:MM；解析失败给 --:--。 */
export function gateTimeText(ts: string): string {
  if (!ts) return '--:--'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '--:--'
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

export function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = `
    .hl-wrap { display: flex; flex-direction: column; gap: 12px; font-size: 13px; }
    .hl-tabs { display: flex; flex-wrap: wrap; gap: 6px; border-bottom: 1px solid var(--border, rgba(128,128,128,.25)); padding-bottom: 8px; }
    .hl-tab { padding: 6px 12px; border-radius: 8px; border: 1px solid var(--border, rgba(128,128,128,.25)); background: transparent; color: inherit; cursor: pointer; font-size: 13px; }
    .hl-tab.active { background: var(--accent, #4f7cff); color: #fff; border-color: transparent; font-weight: 600; }
    .hl-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; align-items: start; }
    .hl-card { border: 1px solid var(--border, rgba(128,128,128,.25)); border-radius: 10px; padding: 12px; background: var(--panel-bg, rgba(128,128,128,.06)); display: flex; flex-direction: column; gap: 8px; }
    .hl-card h4 { margin: 0; font-size: 14px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .hl-muted { opacity: .72; font-size: 12px; }
    .hl-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .hl-input, .hl-select, .hl-textarea { width: 100%; box-sizing: border-box; padding: 7px 9px; border-radius: 7px; border: 1px solid var(--border, rgba(128,128,128,.3)); background: var(--input-bg, rgba(128,128,128,.08)); color: inherit; font: inherit; }
    .hl-textarea { min-height: 96px; resize: vertical; line-height: 1.5; }
    .hl-btn { padding: 6px 12px; border-radius: 7px; border: 1px solid var(--border, rgba(128,128,128,.3)); background: var(--btn-bg, rgba(128,128,128,.12)); color: inherit; cursor: pointer; font-size: 12px; }
    .hl-btn.primary { background: var(--accent, #4f7cff); color: #fff; border-color: transparent; }
    .hl-btn.danger { color: #e55353; border-color: rgba(229,83,83,.4); }
    .hl-list { display: flex; flex-direction: column; gap: 6px; }
    .hl-item { border: 1px solid var(--border, rgba(128,128,128,.2)); border-radius: 8px; padding: 8px 10px; display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
    .hl-mood { display: grid; grid-template-columns: 48px 1fr 56px; gap: 8px; align-items: center; font-size: 12px; }
    .hl-mood-track { position: relative; height: 8px; border-radius: 999px; background: var(--panel-bg, rgba(128,128,128,.18)); overflow: hidden; }
    .hl-mood-fill { height: 100%; border-radius: 999px; background: var(--accent, #4f7cff); }
    .hl-mood-fill.neg { background: #e55353; }
    .hl-mood-base { position: absolute; top: -2px; bottom: -2px; width: 1px; background: rgba(128,128,128,.75); }
    .hl-mood-word { opacity: .72; text-align: right; }
    .hl-tag { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; background: rgba(79,124,255,.16); margin-right: 4px; }
    .hl-pre { margin: 0; padding: 10px; border-radius: 8px; background: rgba(0,0,0,.22); white-space: pre-wrap; word-break: break-word; max-height: 460px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.55; }
    .hl-toast { padding: 7px 10px; border-radius: 7px; font-size: 12px; background: rgba(79,124,255,.15); display: none; }
    .hl-toast.show { display: block; }
    .hl-toast.err { background: rgba(229,83,83,.18); color: #ff7b7b; }
    .hl-btn { align-self: flex-start; white-space: nowrap; }
    .hl-btn:hover:not(:disabled) { background: rgba(128,128,128,.2); }
    .hl-btn:disabled { opacity: .55; cursor: progress; }
    .hl-btn.armed { background: #e55353; color: #fff; border-color: transparent; }
    .hl-btn.primary:hover:not(:disabled) { filter: brightness(1.08); }
    .hl-item { flex-wrap: wrap; }
    .hl-item > div:first-child { min-width: 0; flex: 1 1 220px; overflow-wrap: anywhere; }
    .hl-empty { padding: 14px 10px; text-align: center; border: 1px dashed var(--border, rgba(128,128,128,.3)); border-radius: 8px; font-size: 12px; opacity: .75; }
    .hl-count { font-size: 11px; opacity: .7; }
    .hl-trend { display: flex; flex-direction: column; gap: 2px; }
    .hl-trend svg { max-width: 100%; height: auto; color: inherit; }
    .hl-bridge { border: 1px solid var(--border, rgba(128,128,128,.2)); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; }
    .hl-audit { border-top: 1px dashed var(--border, rgba(128,128,128,.25)); padding-top: 6px; }
    .hl-audit summary { cursor: pointer; font-size: 12px; }
    .hl-audit .hl-list { margin-top: 6px; font-size: 12px; }
    .hl-bridge-row { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; }
    .hl-bridge-name { opacity: .72; white-space: nowrap; }
    .hl-toast { position: sticky; top: 0; z-index: 5; overflow-wrap: anywhere; }
    .hl-toast.show { display: flex; gap: 8px; align-items: flex-start; }
    .hl-toast .hl-x { margin-left: auto; cursor: pointer; opacity: .7; border: 0; background: transparent; color: inherit; font-size: 12px; }
    .hl-skel { height: 12px; border-radius: 6px; background: linear-gradient(90deg, rgba(128,128,128,.12), rgba(128,128,128,.26), rgba(128,128,128,.12)); background-size: 200% 100%; animation: hl-shimmer 1.2s linear infinite; }
    .hl-skel.w40 { width: 40%; } .hl-skel.w60 { width: 60%; } .hl-skel.w80 { width: 80%; }
    @keyframes hl-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
    .hl-tab:hover { background: rgba(128,128,128,.10); }
    .hl-tab:focus-visible, .hl-btn:focus-visible, .hl-input:focus-visible, .hl-select:focus-visible, .hl-textarea:focus-visible { outline: 2px solid var(--accent, #4f7cff); outline-offset: 1px; }
    @media (max-width: 720px) {
      .hl-grid { grid-template-columns: 1fr; }
      .hl-item { flex-direction: column; align-items: stretch; }
      .hl-btn { align-self: stretch; }
    }
    @media (prefers-reduced-motion: reduce) { .hl-skel { animation: none; } }
  `
  document.head.appendChild(style)
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

export function skeletonCard(lines = 3): HTMLDivElement {
  const card = el('div', 'hl-card')
  card.setAttribute('aria-hidden', 'true')
  card.append(el('div', 'hl-skel w40'))
  for (let i = 0; i < lines; i += 1) card.append(el('div', `hl-skel ${i % 2 === 0 ? 'w80' : 'w60'}`))
  return card
}

/** 给没有可见标签的控件补 aria-label / title（用 placeholder 或首个选项文案）。 */
export function a11yPass(root: HTMLElement): void {
  for (const node of root.querySelectorAll('input,select,textarea')) {
    const control = node as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    if (control.getAttribute('aria-label')) continue
    const textLike = control as HTMLInputElement | HTMLTextAreaElement
    const label = textLike.placeholder
      || (control.tagName === 'SELECT' ? (control as HTMLSelectElement).options[0]?.text : '')
      || ''
    if (!label) continue
    control.setAttribute('aria-label', label)
    if (!control.title) control.title = label
  }
}
