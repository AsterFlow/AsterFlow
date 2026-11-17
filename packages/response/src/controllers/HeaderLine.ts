/** O mínimo de uma resposta que um `HeaderLine` usa (a lista de linhas). */
export interface HeaderLineOwner {
  /** Lista viva de linhas (`AsterResponse.headerLines`). */
  readonly lines: () => Array<[string, string]>
  /** `true` depois que os cabeçalhos foram entregues ao transporte: `replace`/`remove` devolvem `false`. */
  readonly committed?: () => boolean
}

/**
 * Identificador de uma linha acrescentada por `AsterResponse.addHeaderLine()`.
 * A linha é a própria tupla `[nome, valor]` guardada em `headerLines`
 * (identidade, não valor): duas linhas iguais são independentes. Depois de
 * `remove()` (ou de `removeHeader(nome)`), `replace()`/`remove()` não fazem nada.
 */
export class HeaderLine {
  #entry: [string, string]
  readonly #owner: HeaderLineOwner

  /** `token` da RFC 9110 §5.6.2 (nome de campo). */
  static readonly NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
  /** Valor de campo: sem CR, LF, NUL nem outros controles (exceto HTAB), RFC 9110 §5.5. */
  // eslint-disable-next-line no-control-regex -- é justamente o que a regra rejeita
  static readonly VALUE = /^[^\x00-\x08\x0A-\x1F\x7F]*$/

  /** Lança `TypeError` na hora para nome/valor inválidos (em vez de um 500 no envio). */
  static validate(name: string, value: string): void {
    if (!HeaderLine.NAME.test(name)) throw new TypeError(`Invalid header name: ${JSON.stringify(name)}`)
    if (typeof value !== 'string' || !HeaderLine.VALUE.test(value)) throw new TypeError(`Invalid value for header "${name}"`)
  }

  constructor(owner: HeaderLineOwner, entry: [string, string]) {
    this.#owner = owner
    this.#entry = entry
  }

  get name(): string { return this.#entry[0] }
  get value(): string { return this.#entry[1] }
  /** A tupla em `headerLines` (para quem ainda opera nela direto). */
  get entry(): [string, string] { return this.#entry }
  /** `true` enquanto a linha ainda está na resposta. */
  get active(): boolean { return this.#owner.lines().includes(this.#entry) }

  /**
   * Troca o valor mantendo a posição. `false` se a linha já saiu ou se os
   * cabeçalhos já foram enviados. Valor inválido (CR/LF...) lança `TypeError`.
   */
  replace(value: string): boolean {
    HeaderLine.validate(this.#entry[0], value)
    if (this.#owner.committed?.()) return false
    const lines = this.#owner.lines()
    const index = lines.indexOf(this.#entry)
    if (index === -1) return false
    const next: [string, string] = [this.#entry[0], value]
    lines[index] = next
    this.#entry = next
    return true
  }

  /** Remove a linha. `false` se ela já tinha saído ou se os cabeçalhos já foram enviados. */
  remove(): boolean {
    if (this.#owner.committed?.()) return false
    const lines = this.#owner.lines()
    const index = lines.indexOf(this.#entry)
    if (index === -1) return false
    lines.splice(index, 1)
    return true
  }
}
