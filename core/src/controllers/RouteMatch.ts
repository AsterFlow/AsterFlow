import type { Method, MethodProps } from '@asterflow/router'
import { Analyze, ErrorLog } from '@asterflow/url-parser'
import type { RouteEntry } from '../types/routes'

/**
 * Resultado de `app.matchRoute()`: a rota casada e os parâmetros do path,
 * extraídos como o `handleRequest` faz (`url.setParser(entry.url)`). O
 * `handleRequest` usa este mesmo objeto: `request.url` vem de `match.url`.
 *
 * `url` e `params` são preguiçosos: um valor dinâmico inválido (ex.:
 * `/users/abc` em `:id.number`) só lança quando eles são lidos, e sempre como
 * `ErrorLog` (o `@asterflow/url-parser` lança `Error` comum com o código
 * `E_*` na mensagem; aqui ele é convertido). O core responde 400 `AST_ERROR`.
 */
export class RouteMatch<
  Entry extends RouteEntry<string, Method<MethodProps>> = RouteEntry<string, Method<MethodProps>>,
  Params extends Record<string, unknown> = Record<string, unknown>
> {
  readonly entry: Entry
  /** Só o path, sem `?query` nem `#fragmento` (o que foi casado). */
  readonly pathname: string
  /** O alvo cru recebido por `matchRoute()` (pode ter `?query`). */
  readonly target: string
  #url: Analyze<string, any> | undefined = undefined

  constructor(entry: Entry, target: string) {
    this.entry = entry
    this.target = target
    this.pathname = RouteMatch.stripQuery(target)
  }

  /** Remove `?query` e `#fragmento` de um alvo. */
  static stripQuery(target: string): string {
    const end = target.search(/[?#]/)
    return end === -1 ? target : target.slice(0, end)
  }

  /**
   * Converte o `Error` comum do url-parser (`Error [E_CAST_NUMBER] at col 7: ...`)
   * em `ErrorLog`. Outros valores voltam como vieram.
   */
  static toErrorLog(err: unknown): unknown {
    if (err instanceof ErrorLog || !(err instanceof Error)) return err
    // eslint-disable-next-line no-control-regex
    const text = err.message.replace(/\u001B\[[0-9;]*m/g, '')
    const found = /^\s*Error \[(E_[A-Z0-9_]+)\](?: at col (\d+))?:\s*([^\n]*)/.exec(text)
    if (!found) return err
    const start = found[2] === undefined ? 0 : Number(found[2])
    return new ErrorLog(found[1]!, found[3]!.trim(), start, start)
  }

  /** O `Method` registrado (`entry.route`). */
  get route(): Entry['route'] {
    return this.entry.route
  }

  /** `true` quando o path da rota tem parâmetros. */
  get isDynamic(): boolean {
    return this.entry.url.ast.isDynamic
  }

  /**
   * `Analyze` do alvo pedido (com a query), com o parser da rota aplicado
   * quando ela é dinâmica. Não lança; `url.getParams()` lança o `Error` comum
   * do url-parser (use `params`, que o converte em `ErrorLog`).
   */
  get url(): Analyze<string, any> {
    this.#url ??= this.isDynamic ? new Analyze(this.target).setParser(this.entry.url) : new Analyze(this.target)
    return this.#url
  }

  /** Parâmetros do path (`{}` numa rota estática). Lança `ErrorLog` se um valor não casa com o tipo. */
  get params(): Params {
    if (!this.isDynamic) return {} as Params
    try {
      return this.url.getParams() as Params
    } catch (err) {
      throw RouteMatch.toErrorLog(err)
    }
  }

  /**
   * Faz o parse dos params AGORA e os devolve (mesmo resultado de `params`).
   * Forma explícita de validar a rota; lança `ErrorLog` se um valor não casa com o tipo.
   */
  parse(): Params {
    return this.params
  }

  /**
   * Como `params`, mas sem lançar: `{ ok: true, params }` ou
   * `{ ok: false, error }` (`error` é `ErrorLog` para falhas de tipo do path).
   */
  tryParams(): { ok: true, params: Params } | { ok: false, error: ErrorLog } {
    try {
      return { ok: true, params: this.params }
    } catch (err) {
      return { ok: false, error: err instanceof ErrorLog ? err : new ErrorLog('E_PARAMS', String(err instanceof Error ? err.message : err), 0, 0) }
    }
  }
}
