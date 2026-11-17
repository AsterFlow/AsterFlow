import { CsrfFailures, type CsrfFailure } from '../types/csrf'
import { CsrfOrigin, type CsrfTrustedOrigins } from './CsrfOrigin'

/**
 * Fetch Metadata (`Sec-Fetch-Site`, W3C): `same-origin` e `none` (navegação
 * iniciada pelo usuário) passam; qualquer outro valor (`same-site`,
 * `cross-site` ou desconhecido) só passa com um `Origin` da allowlist.
 *
 * Mais estrito que a política de isolamento do W3C, que aceita `same-site`:
 * subdomínios irmãos (que podem ser comprometidos ou plantar cookies) precisam
 * estar em `trustedOrigins`. Sem o header (navegador antigo, cliente não-navegador)
 * a decisão fica com as demais verificações.
 *
 * @internal
 */
export class CsrfFetchMetadata {
  static check(headers: Readonly<Record<string, string>>, trusted: CsrfTrustedOrigins): CsrfFailure | undefined {
    const site = headers['sec-fetch-site']
    if (site === undefined || site === 'same-origin' || site === 'none') return undefined
    const origin = headers.origin === undefined ? undefined : CsrfOrigin.parse(headers.origin)
    return origin && CsrfOrigin.isTrusted(origin, trusted) ? undefined : CsrfFailures.FETCH_SITE_REJECTED
  }
}
