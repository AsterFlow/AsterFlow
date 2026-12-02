/**
 * Copies plain objects and arrays, recursively; every other value (class instances,
 * buffers, files, dates) is kept by reference. A `__proto__` key, which `JSON.parse`
 * creates as an own property, is dropped: copying it would replace the prototype.
 *
 * @param value - Value to copy.
 * @returns The copy.
 */
export function copyPlain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyPlain)
  if (typeof value !== 'object' || value === null) return value
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return value
  const copy: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (key !== '__proto__') copy[key] = copyPlain(item)
  }
  return copy
}
