import type { BaseContext, BodyMap, Responders } from '@asterflow/response'
import type { AnySchema, DefaultMethodProps, InferSchema, MergeProps, MethodProps } from '@asterflow/router'
import type { CookieLocals, CookieOptions, CookieScope, UnsignResult } from './cookie'
import type { InferCookieRequestFragment } from './inferRequest'

/**
 * Fallback ambiente: membros adicionados pelos mixins. São opcionais porque os
 * tipos de `AsterRequest`/`AsterResponse` são globais, mas os membros só existem
 * nos objetos de apps que registraram o plugin (os mixins são por app).
 */
declare module '@asterflow/request' {
  interface RequestLocals {
    /** Estado do `cookiePlugin` por requisição (cache do header e dos `unsign`). */
    cookie?: CookieLocals
  }

  interface AsterRequest {
    /** Cookies do header `Cookie` (lazy, em cache); numa rota com `.cookies(schema)`, a saída do schema. */
    cookies?: Readonly<Record<string, string>>
    /** Valor cru do header, mesmo numa rota com `.cookies(schema)`. */
    getCookie?(name: string): string | undefined
    /** Valor verificado de um cookie assinado; `undefined` se ausente, adulterado ou expirado. */
    getSignedCookie?(name: string): string | undefined
    /** Resultado completo da verificação (`rotated`, `expiresAt`), em cache por requisição. */
    unsignCookie?(name: string): UnsignResult | undefined
    /** `true` se o cookie assinado validou com um segredo antigo. */
    isCookieRotated?(name: string): boolean
  }
}

declare module '@asterflow/response' {
  // Declaration merging exige os mesmos parâmetros de tipo da classe, mesmo sem uso aqui.
  /* eslint-disable @typescript-eslint/no-unused-vars */
  interface AsterResponse<
    RawResponder extends Responders = Responders,
    BodySchema extends BodyMap<RawResponder> = BodyMap<RawResponder>,
    StatusCode extends keyof BodySchema = keyof BodySchema,
    Context extends BaseContext = BaseContext
  > {
    cookie?(name: string, value: string, options?: CookieOptions): this
    signedCookie?(name: string, value: string, options?: CookieOptions): this
    /** Reemite um cookie verificado (ex.: rotacionado) mantendo o `expiresAt` original. */
    resignCookie?(name: string, result: UnsignResult, options?: Omit<CookieOptions, 'maxAge' | 'expires'>): this
    clearCookie?(name: string, options?: Omit<CookieOptions, 'maxAge' | 'expires'>): this
    /** Registra uma linha `Set-Cookie` pronta no escopo nome + Domain + Path (substitui a anterior do mesmo escopo). */
    setCookieLine?(name: string, line: string, scope?: CookieScope): this
    /** Linhas `Set-Cookie` definidas pelo plugin nesta resposta. */
    getSetCookies?(): string[]
  }
  /* eslint-enable @typescript-eslint/no-unused-vars */
}

/** `.cookies(schema, { signed })` no builder. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    cookies?: { schema: AnySchema, signed: readonly string[] }
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    cookies<const S extends AnySchema>(
      schema: S,
      options?: { signed?: readonly (keyof InferSchema<S> & string)[] }
    ): MethodClass<MergeProps<Props, { requestExt: Props['requestExt'] & InferCookieRequestFragment<S> }>>
  }
}
