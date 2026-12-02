/** Socket that answers pings (see `NodeTransport`). */
export interface HeartbeatTarget {
  isAlive: boolean
  ping(): void
  terminate(): void
}
