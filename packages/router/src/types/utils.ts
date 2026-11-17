export type Prettify<T> = { [K in keyof T]: T[K] } & {}

/**
 * Funde `Patch` em `Props`. Sem `Prettify` de propósito: cada elo do builder
 * passa por aqui, e forçar o mapeamento a cada elo explode a instanciação
 * com schemas `zod` grandes.
 */
export type MergeProps<Props, Patch> = Omit<Props, keyof Patch> & Patch
