import type { AnyAdapter } from '@asterflow/adapter'
import type { InferPluginProps, UseConfigArgs } from '@asterflow/plugin'
import type { MergeProps, MethodKeys } from '@asterflow/router'
import type { Reminist } from 'reminist'
import type { AsterFlowInstance } from '../controllers/Asterflow'
import type { AsterFlowDef } from './asterflow'
import type { AnyReminist, InferReministContext } from './reminist'

/**
 * Internal types of `controllers/Asterflow.ts` (not re-exported by `index.ts`).
 */

/**
 * AsterFlow application: the instance plus the plugin extensions of `Def`.
 * Publicly exposed as the `AsterFlow` type (merged with the constructor in `controllers/Asterflow.ts`).
 *
 * @typeParam Def - Application definition.
 */
export type AsterFlowApp<Def extends AsterFlowDef = AsterFlowDef> = AsterFlowInstance<Def> & Def['extension']

/**
 * Adds `Routes` to the definition. `Def` is destructured with `infer` and rebuilt
 * as a flat literal: this avoids nesting `Omit<Omit<...>> & ...` on every link of
 * the chain (the cause of TS2589 with 8+ plugins/controllers).
 *
 * Fallback (non-standard `Def`): the old MergeProps form, which degrades instead of becoming `never`.
 *
 * Measured and rejected: flattening with a mapped type per link
 * (`{ [K in keyof (C & Routes)]: ... }` on routes or extensions) nests deferred
 * mapped types and brings TS2589 back at 50 controllers / 100 plugins. The plain
 * intersection is linear for extensions and ~O(n^2) for routes (`test-d/ts-depth.test-d.ts`).
 *
 * @typeParam Def - Current application definition.
 * @typeParam Routes - Routes being added.
 */
export type WithRoutes<Def extends AsterFlowDef, Routes> =
  Def extends { drive: infer D extends AnyAdapter, routes: Reminist<infer C, MethodKeys[]>, extension: infer E extends object }
    ? AsterFlowApp<{ drive: D, routes: Reminist<C & Routes, MethodKeys[]>, extension: E }>
    : AsterFlowApp<MergeProps<Def, { routes: Reminist<InferReministContext<Def['routes']> & Routes, MethodKeys[]> }>>

/**
 * Applies the extension `Ext` of a plugin (`.use()`) to `Def`, without nesting `MergeProps`.
 *
 * @typeParam Def - Current application definition.
 * @typeParam Ext - Plugin extension.
 */
export type WithExtension<Def extends AsterFlowDef, Ext> =
  Def extends { drive: infer D extends AnyAdapter, routes: infer R extends AnyReminist, extension: infer E extends object }
    ? AsterFlowApp<{ drive: D, routes: R, extension: E & Ext }>
    : AsterFlowApp<MergeProps<Def, { extension: Def['extension'] & Ext }>>

/**
 * Arguments after the plugin in `app.use(plugin, ...)`: the plugin config
 * (`UseConfigArgs`), or an impossible `[never]` tuple when the app does not
 * satisfy the instance type the plugin declared in `Plugin.create<Path, Instance>()`.
 * This is what makes `ResolvedPlugin` safe to hand the app to hooks typed with
 * the declared instance. A plugin that keeps the default instance (`AnyAsterflow`)
 * is accepted without comparing the app, so a generic app (`Def` not yet known)
 * still resolves the config arguments.
 *
 * @typeParam Def - Definition of the app.
 * @typeParam Plug - The plugin being registered.
 */
export type UseArgs<Def extends AsterFlowDef, Plug> =
  [AsterFlowInstance<AsterFlowDef>] extends [InferPluginProps<Plug>['instance']]
    ? UseConfigArgs<Plug>
    : [AsterFlowApp<Def>] extends [InferPluginProps<Plug>['instance']] ? UseConfigArgs<Plug> : [incompatibleInstance: never]
