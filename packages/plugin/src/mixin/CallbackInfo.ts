/**
 * Estado de uma chamada interceptada por `inject` (equivalente ao
 * `CallbackInfo`/`CallbackInfoReturnable` do Sponge Mixin).
 *
 * - `before`: pode alterar `args` ou cancelar com `cancel(valor)` (o original não roda).
 * - `after`: lê/troca `returnValue`.
 */
export class CallbackInfo<Args extends unknown[] = unknown[], Result = unknown> {
  #cancelled = false

  constructor(
    /** Instância em que o método foi chamado. */
    readonly target: object,
    /** Nome do método interceptado. */
    readonly method: string,
    /** Argumentos (mutáveis no `before`). */
    public args: Args,
    /** Retorno do método (definido no `after` ou via `cancel`). */
    public returnValue?: Result
  ) {}

  get cancelled(): boolean {
    return this.#cancelled
  }

  /** Impede a execução do original (e dos `before` seguintes); `value` vira o retorno. */
  cancel(value?: Result): void {
    this.#cancelled = true
    this.returnValue = value
  }
}
