/** Client data used in the forwarding headers (`ForwardedHeaders`). */
export interface ForwardedInfo {
  /** Client IP (absent when the runtime does not provide it). */
  ip: string | undefined
  /** Protocol used by the client (`http`/`https`); absent without a valid `Host`. */
  proto: string | undefined
  /** Host the client asked for. */
  host: string | undefined
}
