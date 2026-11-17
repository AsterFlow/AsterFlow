import type { AsterResponse } from '@asterflow/response'
import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { CsrfRouteOptions } from './csrf'

/**
 * Membros adicionados pelo mixin. Num app sem o plugin, chamá-los lança
 * `CsrfError` com código `STATE_MISSING`.
 */
declare module '@asterflow/request' {
  interface RequestLocals {
    /** Resposta da requisição atual (gravada no `onRequest`; `csrfToken()` agenda o `Set-Cookie` nela). */
    csrfResponse?: AsterResponse
    /** Token já emitido nesta requisição (sem máscara). */
    csrfToken?: string
  }

  interface AsterRequest {
    /** Token CSRF da requisição (emite o cookie/grava na sessão se preciso). */
    csrfToken(): string
    /** Gera um token novo, descartando o atual (chame após login). */
    csrfRotate(): string
  }
}

/** `.csrf(false)` desliga a proteção na rota; `.csrf({...})` sobrescreve opções. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    csrf?: false | CsrfRouteOptions
  }

  // Declaration merging exige os mesmos parâmetros de tipo da classe.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface MethodClass<Props extends MethodProps = DefaultMethodProps> {
    csrf(options: false | CsrfRouteOptions): this
  }
}
