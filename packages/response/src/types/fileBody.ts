/** Byte range of `FileBody.open()`, as in `fs.createReadStream`. */
export interface FileBodyOptions {
  /** First byte. Default: 0. */
  start?: number
  /** Last byte, inclusive. Default: the end of the file. */
  end?: number
}
