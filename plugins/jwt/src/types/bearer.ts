/** Parameters of the `WWW-Authenticate: Bearer` challenge (RFC 6750 §3). */
export interface BearerChallenge {
  /** Challenge `realm`. */
  realm: string
  /** OAuth 2.0 error code (RFC 6750 §3.1). */
  error?: 'invalid_request' | 'invalid_token' | 'insufficient_scope'
  /** Readable `error_description`. */
  description?: string
  /** Required scopes (`scope`). */
  scope?: string
}

/** Bearer token extracted from the request and its source. */
export interface BearerCredential {
  token: string
  source: 'header' | 'cookie'
}
