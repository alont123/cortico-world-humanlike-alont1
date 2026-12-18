/** 「一起」的配置段：worlds.humanlike.together。 */
import type { ConfigGroup } from 'cortico/core/types.ts'

export interface TogetherConfigSection {
  /** 攒下来的共同经历保留几天。太老的翻出来不像记得，像在查档案。 */
  keepDays: number;
  /** 自动处理明确的记事、约定、改口、暂停和恢复。 */
  autoTrack: boolean;
  /** 旧设置只为配置往返保留。共同经历不再进入共享前缀。 */
  momentsInPrompt: number;
  /** 旧设置只为配置往返保留。待续话题不再进入共享前缀。 */
  threadsInPrompt: number;
  /** 同一个话头最多悬几天，超了自动标成过期（不再进提示词） */
  threadExpireDays: number;
  /** 一天最多记几条。满了之后的调用会被拒，逼她挑重要的记。 */
  maxMomentsPerDay: number;

  /**
   * 那个人的标识。用来把「一起」限定在他身上 —— 群里那些人的事不该进这个账。
   * 空 = 谁都可以。
   */
  favoredKey: string;
  /** 提示词里怎么称呼那个人。 */
  favoredName: string;

  /** 落盘防抖（毫秒）。 */
  flushMs: number;
}

export const TOGETHER_DEFAULTS: TogetherConfigSection = {
  keepDays: 21,
  autoTrack: true,
  momentsInPrompt: 2,
  threadsInPrompt: 0,
  threadExpireDays: 14,
  maxMomentsPerDay: 12,
  favoredKey: '',
  favoredName: '他',
  flushMs: 1500,
}

export const TOGETHER_CONFIG_GROUP: ConfigGroup = {
  id: 'world:together',
  owner: 'world:together',
  schema: {
    type: 'object',
    title: '一起',
    description: '共同经历按接入端、会话和发言人分别保存，只在对象明确时查阅。保存后重新挂载生效。',
    properties: {
      'worlds.together.keepDays': {
        type: 'integer', title: '共同经历保留', minimum: 1, maximum: 365,
        'x-suffix': '天', 'x-hot': false,
        description: '可回忆最近多少天的经历，默认 21 天。更早记录仍留在本地文件里。',
      },
      'worlds.together.autoTrack': {
        type: 'boolean', title: '自动记事和跟进改口', 'x-hot': false,
        description: '私聊或在群里叫到角色时，识别明确的记事与改口。「先别问」暂停相应话题，明确允许后恢复。关闭后仍可用工具手动管理，已有暂停保留。重新挂载后生效。',
      },
      'worlds.together.threadExpireDays': {
        type: 'integer', title: '话头最多悬', minimum: 1, maximum: 120,
        'x-suffix': '天', 'x-hot': false,
        description: '到期后退出待续列表。',
      },
      'worlds.together.maxMomentsPerDay': {
        type: 'integer', title: '一天最多记几条', minimum: 1, maximum: 100,
        'x-suffix': '条', 'x-hot': false,
        description: '单日最多新增的共同经历条数，更新已有记录不消耗名额。',
      },
      'worlds.together.favoredKey': {
        type: 'string', title: '记在谁身上', 'x-hot': false,
        description: '填写后只允许此账号读写自己的记录，按结构化发言人核对。留空时每人分别记。',
      },
      'worlds.together.favoredName': {
        type: 'string', title: '怎么称呼他', 'x-hot': false,
        description: '旧工具调用中可接受的称呼。仍以本次发言人的账号为准。',
      },
      'worlds.together.flushMs': {
        type: 'integer', title: '落盘防抖', minimum: 100, maximum: 60_000,
        'x-suffix': '毫秒', 'x-hot': false,
        description: '改动后隔多久写盘。她可能连着记好几条，不必每条都落。',
      },
    },
  },
}
