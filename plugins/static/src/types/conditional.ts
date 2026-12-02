/** Validators of the resource for conditional requests. */
export type Validators = {
  /** Current ETag of the resource. */
  etag?: string
  /** Modification date; absent = the server does not send Last-Modified (`lastModified: false`): the date forms are ignored. */
  mtime?: Date
}

/** Request headers (lowercase names). */
export type RequestHeaders = Record<string, string | undefined>
