export const publishOptions = {
  original: '原创',
  collection: '合集',
  tips: '赞赏',
  ai: 'AI 声明',
} as const
export const publishStates = ['待核对', '待在微信手工设置', '本人已在微信核对', '不适用'] as const
export type PublishOptions = Partial<Record<keyof typeof publishOptions, (typeof publishStates)[number]>>
