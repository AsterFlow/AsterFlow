import type { Runtime } from '@asterflow/adapter'
import type { HookArgs } from '@asterflow/plugin'
import type { AsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import type { AnyAsterflow } from 'asterflow'
import { JWTErrorCodes, type JWTPayload, type JWTPluginConfig, type JWTRouteOptions } from '../types/jwt'
import { BearerToken } from './BearerToken'
import type { JWT } from './JWT'
import { JWTError } from './JWTError'
import { JWTScope } from './JWTScope'

const C = JWTErrorCodes

/** Contexto do plugin depois do `listen()`: a config mais a instância criada pelo `derive`. */
export type JWTGuardContext = JWTPluginConfig & { jwt: JWT<JWTPayload> }

/** Lógica do `onRequest`: só age em rotas com `.jwt(...)`. */
export class JWTGuard {
  /**
   * Sem atalho para preflight CORS: a busca de rota é por método, então o guard
   * só vê um `OPTIONS` quando a própria rota `OPTIONS` pediu `.jwt()`, e isso
   * precisa ser cumprido. Responder preflights é trabalho do plugin de CORS.
   */
  static async handle({ request, response, router, logger, context }: HookArgs<AnyAsterflow, JWTGuardContext>): Promise<AsterResponse | undefined> {
    const options = router?.route.extensions.jwt
    if (!options) return undefined

    try {
      const cookie = options.cookie ?? context.cookie
      const credential = BearerToken.fromHeaders(request.getHeaders(), cookie)
      if (!credential) {
        if (options.optional) return undefined
        throw new JWTError('No credentials', C.TOKEN_MISSING)
      }

      const { payload: claims } = await context.jwt.verify(credential.token, options.verify)
      if (options.scopes && options.scopes.length > 0 && !JWTScope.hasAll(claims, options.scopes)) {
        throw new JWTError('Insufficient scope', C.INSUFFICIENT_SCOPE)
      }
      if (options.authorize && !await JWTGuard.authorize(options.authorize, claims, request, logger)) {
        throw new JWTError('Authorization denied', C.FORBIDDEN)
      }

      request.extend({ jwt: claims })
      return undefined
    } catch (error) {
      const jwtError = JWTError.from(error)
      // Só o código interno vai para o log; o token nunca.
      if (jwtError.status >= 500) logger.error('JWT verification failed', jwtError, { Code: jwtError.code })
      else logger.debug('JWT rejected', { Code: jwtError.code, Path: request.getPathname() })
      return jwtError.toResponse(response, { realm: context.realm, scopes: options.scopes })
    }
  }

  /** `authorize` que lança conta como negado (403), não como 500. */
  private static async authorize(
    authorize: NonNullable<JWTRouteOptions<JWTPayload>['authorize']>,
    payload: JWTPayload,
    request: AsterRequest<Runtime>,
    logger: HookArgs<AnyAsterflow>['logger']
  ): Promise<boolean> {
    try {
      return await authorize(payload, request) === true
    } catch (error) {
      logger.error('JWT authorize() threw', error)
      return false
    }
  }
}
