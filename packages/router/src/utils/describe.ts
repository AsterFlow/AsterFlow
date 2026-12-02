/** Short name of a value for an error message: `undefined`, `an array`, `a plain object`, `an instance of Response`. */
export function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'an array'
  if (typeof value !== 'object') return typeof value
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype ? 'a plain object' : `an instance of ${value.constructor?.name || 'a class'}`
}
