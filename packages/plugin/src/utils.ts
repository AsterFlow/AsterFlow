/**
 * Merges options over their defaults: a key set to `undefined` keeps the default, as if
 * it had been left out.
 *
 * @internal
 * @param base - Default values (not mutated).
 * @param override - Values that win when they are not `undefined` (not mutated).
 * @returns A new object.
 */
export function mergeDefined<T extends object>(base: T, override: Partial<T> | undefined): T {
  const merged: T = { ...base }
  if (override) {
    for (const key of Object.keys(override) as (keyof T)[]) {
      const value = override[key]
      if (value !== undefined) merged[key] = value as T[keyof T]
    }
  }
  return merged
}

/**
 * Refuses option names a plugin does not know, which would otherwise be ignored.
 *
 * @internal
 * @param where - Start of the message, e.g. `cors` or `http-proxy: routes["/api"]`.
 * @param options - Options to check (the plugin context works: `creator` and `version` are skipped).
 * @param known - Accepted names.
 * @param aliases - Common wrong name -> right name, used in the hint.
 * @throws {TypeError} `cors: unknown option "origins". Did you mean "origin"?`, or `... Known options: a, b.`
 */
export function assertKnownOptions(where: string, options: object, known: readonly string[], aliases: Readonly<Record<string, string>> = {}): void {
  for (const key of Object.keys(options)) {
    if (known.includes(key) || key === 'creator' || key === 'version') continue
    const lower = key.toLowerCase()
    const meant = Object.hasOwn(aliases, key) ? aliases[key] : known.find((name) => name.toLowerCase() === lower)
    throw new TypeError(`${where}: unknown option "${key}". ${meant === undefined ? `Known options: ${known.join(', ')}.` : `Did you mean "${meant}"?`}`)
  }
}

/**
 * Tells a thenable (anything with a callable `then`, as `await` does) from a plain value.
 *
 * @typeParam T - Settled value type.
 * @param value - Any value.
 * @returns `true` when `value` must be awaited.
 */
export function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function'
}
