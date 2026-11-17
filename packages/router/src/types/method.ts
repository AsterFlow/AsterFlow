import type { Runtime } from '@asterflow/adapter'
import type { AnyAsterflow } from 'asterflow'
import type { AsterRequest } from '@asterflow/request'
import type { Responders, AsterResponse } from '@asterflow/response'
import type { Analyze } from '@asterflow/url-parser'
import type { AnyMiddleware, MiddlewareOutput } from './mindleware'
import type { StripRouteGroups } from './router'
import type { AnySchema, InferSchema } from './schema'
import type { MergeProps } from './utils'

export const METHODS = ['all', 'get', 'post', 'put', 'delete', 'options', 'head', 'patch'] as const

export type MethodKeys = typeof METHODS[number]

/** Normaliza `type()` para tupla: `'post'` vira `readonly ['post']`. */
export type NormalizeMethods<K extends MethodKeys | readonly MethodKeys[]> =
  K extends readonly MethodKeys[] ? K : readonly [K]

/** Entrada aceita por `.use()` e pelas opções `use`: item único ou array. */
export type UseInput = AnyMiddleware | readonly AnyMiddleware[]

/** Achata os argumentos variádicos de `.use(a, [b, c])` para tupla única. */
export type FlattenUse<Args extends readonly unknown[]> =
  Args extends readonly [infer Head, ...infer Tail]
    ? Head extends readonly AnyMiddleware[]
      ? [...Head, ...FlattenUse<Tail>]
      : Head extends AnyMiddleware ? [Head, ...FlattenUse<Tail>] : never
    : []

/** Dados de plugins por rota (`route.extensions`); plugins tipam a própria chave via augmentation. */
export interface RouteExtensions {
  [key: string]: unknown
  /**
   * `true`: o core não lê o corpo antes da rota (nada é bufferizado). O
   * handler e os middlewares recebem `schema: undefined`, `.schema()` não é
   * aplicado e o corpo fica em `request.getBodyStream()` (proxy, upload).
   */
  rawBody?: boolean
}

/** Definição única que tipa uma rota; cada elo do builder troca só o campo que muda. */
export interface MethodProps {
  responder: Responders
  path: string
  drive: Runtime
  methods: readonly MethodKeys[]
  schema: AnySchema
  middlewares: readonly AnyMiddleware[]
  requestExt: Record<string, unknown>
  // Supertipo de todo handler: preserva o `H` capturado em `.handler(fn)`.
  handler: ((...args: never[]) => unknown) | undefined
}

export interface DefaultMethodProps extends MethodProps {
  methods: readonly ['get']
  middlewares: []
  requestExt: {}
  handler: undefined
}

/** Props de rota a partir de um patch parcial sobre `DefaultMethodProps`. */
export type Route<Patch extends object = {}> = MergeProps<DefaultMethodProps, Patch>

/** Opções de `new Method(options)`; o handler entra só por `.handler(fn)`. */
export type MethodOptions = {
  path?: string
  name?: string
  methods?: readonly MethodKeys[]
  use?: UseInput
  schema?: AnySchema
}

/** Props inferidas das opções literais de `new Method({...})`. */
export type OptionsProps<O extends MethodOptions> = Route<{
  path: O extends { path: infer P extends string } ? StripRouteGroups<P> : string
  methods: O extends { methods: infer M extends readonly MethodKeys[] } ? M : readonly ['get']
  middlewares: O extends { use: infer U extends UseInput } ? FlattenUse<[U]> : []
  schema: O extends { schema: infer S extends AnySchema } ? S : AnySchema
}>

/**
 * Espalha o contexto dos middlewares direto nos args do handler. As chaves
 * base são omitidas: um middleware não sobrescreve `response` via `next()`.
 */
export type SpreadMiddlewareContext<Context> =
  Context extends Record<string, unknown>
    ? Omit<Context, 'instance' | 'request' | 'response' | 'url' | 'schema' | 'plugins'>
    : unknown

/**
 * Contextos dos plugins vistos no argumento `plugins` dos handlers. As rotas
 * são criadas antes do app (e podem ir para vários apps), então os plugins
 * do app não são inferíveis pelo `Method`: cada plugin (ou o app) tipa a sua
 * chave por augmentation, ex.:
 * `declare module '@asterflow/router' { interface PluginContexts { secret: string } }`.
 * Sem augmentation, o argumento segue `Record<string, unknown>`; com ela, só
 * as chaves declaradas (uma chave com erro de digitação não compila).
 */
export interface PluginContexts {}

export type MethodHandler<Props extends MethodProps> = (args: {
  instance: AnyAsterflow
  request: ExtendedRequest<Props['drive'], Props['requestExt']>
  response: AsterResponse<Props['responder']>
  url: Analyze<string, Analyze<Props['path']>>
  schema: InferSchema<Props['schema']>
  /**
   * Contextos dos plugins achatados num objeto (chaves iguais: o último
   * `use()` vence). Para o contexto de um plugin sem colisão: `instance.plugin(plugin)`.
   */
  plugins: [keyof PluginContexts] extends [never] ? Record<string, unknown> : PluginContexts
} & SpreadMiddlewareContext<MiddlewareOutput<Props['middlewares']>>) =>
  | Promise<AsterResponse<Props['responder']>>
  | AsterResponse<Props['responder']>

/** `RequestExt` substitui (não apenas adiciona) as chaves do request base. */
export type ExtendedRequest<
  Drive extends Runtime,
  RequestExt extends Record<string, unknown>
> = Omit<AsterRequest<Drive>, keyof RequestExt> & RequestExt
