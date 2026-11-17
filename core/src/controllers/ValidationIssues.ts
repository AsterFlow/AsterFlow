/**
 * Conversão do erro de um `safeParse` que falhou (zod, tsh...) nos `issues`
 * do 422 `VALIDATION_FAILED` do core. Plugins que validam por conta própria
 * (ex.: cookie) usam a mesma forma.
 */
export class ValidationIssues {
  /**
   * Classe só com estáticos. O construtor explícito, chamado uma vez no
   * carregamento, existe porque a cobertura de funções do Bun conta o
   * construtor implícito como função nunca chamada (ver core-fixes.md).
   */
  constructor() {}
  // Só para a cobertura de funções do JSC/bun: sem uma instância, o construtor (classe só
  // com statics) conta como função nunca chamada. Não remover (ver .handoff/core-fixes.md).
  static { void new ValidationIssues() }

  /**
   * `String(error)` interpretado como JSON (o `ZodError` serializa a lista de
   * issues assim); quando não é JSON, `{ message: String(error) }`. Sem erro, `{}`.
   */
  static from(error: unknown): unknown {
    try {
      return JSON.parse(String(error ?? '{}'))
    } catch {
      return { message: String(error) }
    }
  }
}
