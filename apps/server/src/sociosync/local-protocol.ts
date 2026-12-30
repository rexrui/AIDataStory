export const maxImageBytes = 16 * 1024 * 1024
export class InputError extends Error {}

export function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Object.keys(value).every((key) => fields.includes(key))
  )
    throw new InputError('JSON 对象包含未知字段或格式有误')
  return value as Record<string, unknown>
}
