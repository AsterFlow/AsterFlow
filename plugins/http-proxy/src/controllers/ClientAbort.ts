/** Abort reason when the client disconnects (not an upstream failure: no 502, debug log). */
export class ClientAbort extends Error {
  constructor() {
    super('Client disconnected')
    this.name = 'ClientAbort'
  }
}
