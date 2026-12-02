/** Flattens intersections into a single object for reading in the editor. */
export type Prettify<T> = { [K in keyof T]: T[K] } & {}

/**
 * Merges `Patch` into `Props`. No `Prettify` on purpose: every builder link
 * goes through here, and forcing the mapping on every link blows up instantiation
 * with large `zod` schemas.
 */
export type MergeProps<Props, Patch> = Omit<Props, keyof Patch> & Patch
