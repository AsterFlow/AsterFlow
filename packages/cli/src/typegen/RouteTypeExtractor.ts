// Extracts, at build/generate time, the typed responses of each route (TS Program + TypeChecker).
// `typescript` never enters the server runtime: only the CLI imports this module.
import { createHash } from 'crypto'
import { dirname, relative, resolve, sep } from 'path'
import { performance } from 'perf_hooks'
import ts from 'typescript'
import { RoutePaths } from './RoutePaths'
import { SchemaWriter } from './SchemaWriter'
import type { JsonSchema, RouteTypeEntry, RouteTypeExtractorOptions, RouteTypeExtractorResult, RouteTypeManifest, TypegenDiagnostic } from '../types/typegen'

/** Status/body pair read from the type of an `AsterResponse`. */
interface ResponseCandidate {
  status: number
  /** `undefined` = unreadable body (becomes `{}` with a warning). */
  body: ts.Type | undefined
  binary: boolean
  /** Node the body warnings are anchored to (the `return` expression). */
  node: ts.Node
}

/**
 * Discovers routes by walking every `X.handler(fn)` call whose result has
 * the phantom key `[RouteProps]` (fs default export, `Router` children,
 * inline controller) and converts the return type of `fn` (plus the
 * middleware short-circuits) into JSON Schema.
 */
export class RouteTypeExtractor {
  readonly #tsconfig: string
  readonly #root: string
  readonly #routesDir: string

  constructor({ tsconfig, root, routesDir }: RouteTypeExtractorOptions) {
    this.#tsconfig = resolve(tsconfig)
    this.#root = resolve(root ?? dirname(this.#tsconfig))
    this.#routesDir = resolve(routesDir ?? resolve(this.#root, 'src/routes'))
  }

  /** Creates (or reuses, with `oldProgram`) the Program and generates the manifest. Never throws on an invalid route. */
  run(oldProgram?: ts.Program): RouteTypeExtractorResult<ts.Program> {
    const started = performance.now()
    const program = this.#createProgram(oldProgram)
    const checker = program.getTypeChecker()
    const programTime = performance.now() - started

    const run = new ExtractionRun(checker, this.#root, this.#routesDir)
    const files = program.getSourceFiles().filter((file) => this.#isProjectFile(file))
    for (const file of files) run.visit(file)
    const manifest = run.manifest()
    return { program, manifest, diagnostics: run.diagnostics, timings: { program: programTime, extract: performance.now() - started - programTime } }
  }

  #createProgram(oldProgram?: ts.Program): ts.Program {
    const config = ts.readConfigFile(this.#tsconfig, (path) => ts.sys.readFile(path))
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'))
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(this.#tsconfig), undefined, this.#tsconfig)
    const options: ts.CompilerOptions = { ...parsed.options, noEmit: true, skipLibCheck: true }
    return ts.createProgram({ rootNames: parsed.fileNames, options, oldProgram })
  }

  #isProjectFile(file: ts.SourceFile): boolean {
    if (file.isDeclarationFile) return false
    const rel = relative(this.#root, file.fileName)
    if (rel.startsWith('..') || rel.split(/[\\/]/).includes('node_modules')) return false
    return !/\.gen\.[cm]?[jt]s$/.test(file.fileName)
  }

}

/** State of one run: routes, diagnostics and the shared `SchemaWriter` (unique $defs). */
class ExtractionRun {
  readonly diagnostics: TypegenDiagnostic[] = []
  readonly #routes: RouteTypeEntry[] = []
  readonly #checker: ts.TypeChecker
  readonly #root: string
  readonly #routesDir: string
  readonly #writer: SchemaWriter

  constructor(checker: ts.TypeChecker, root: string, routesDir: string) {
    this.#checker = checker
    this.#root = root
    this.#routesDir = routesDir
    this.#writer = new SchemaWriter(checker, root)
  }

  visit(file: ts.SourceFile): void {
    const walk = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'handler' && node.arguments.length > 0) {
        this.#route(node, file)
      }
      ts.forEachChild(node, walk)
    }
    walk(file)
  }

  /** Final manifest; `hash` covers only `{ routes, $defs }` (comments/formatting change nothing). */
  manifest(): RouteTypeManifest {
    const { defs: $defs, rename } = this.#writer.finalize()
    const routes = this.#routes
      .map((route) => ({ ...route, responses: Object.fromEntries(Object.entries(route.responses).map(([status, schema]) => [status, rename(schema)])) }))
      .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method) || a.source.localeCompare(b.source))
    const hash = createHash('sha1').update(JSON.stringify({ routes, $defs })).digest('hex')
    return { version: 1, hash, routes, $defs }
  }

  /** Project-relative path of the file that declares `node`. */
  #file(node: ts.Node): string {
    return relative(this.#root, node.getSourceFile().fileName).split(sep).join('/')
  }

  #source(node: ts.Node): string {
    const file = node.getSourceFile()
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
    return `${this.#file(node)}:${line}`
  }

  #warn(node: ts.Node, message: string): void {
    const source = this.#source(node)
    if (!this.diagnostics.some((diagnostic) => diagnostic.source === source && diagnostic.message === message)) this.diagnostics.push({ message, source })
  }

  /** Property with a `unique symbol` key (e.g. `[RouteProps]`) by the symbol name. */
  #symbolProperty(type: ts.Type, name: string): ts.Type | undefined {
    const property = this.#checker.getPropertiesOfType(type).find((candidate) => candidate.getName().startsWith(`__@${name}@`))
    return property && this.#checker.getTypeOfSymbol(property)
  }

  #prop(type: ts.Type, name: string): ts.Type | undefined {
    const property = type.getProperty(name)
    return property && this.#checker.getTypeOfSymbol(property)
  }

  #route(call: ts.CallExpression, file: ts.SourceFile): void {
    const props = this.#symbolProperty(this.#checker.getTypeAtLocation(call), 'RouteProps')
    if (!props) return
    const path = this.#path(call, props, file)
    if (path === undefined) {
      this.#warn(call, 'non-literal path, skipped')
      return
    }
    const methods = this.#methods(props)
    let responses: Record<string, JsonSchema>
    try {
      responses = this.#responses([...this.#handlerResponses(call), ...this.#middlewareResponses(call, props)])
    } catch (error) {
      // A route with a problematic type does not bring down the whole manifest.
      this.#warn(call, `response types not extracted: ${error instanceof Error ? error.message : String(error)}`)
      responses = {}
    }
    const source = this.#file(call)
    for (const method of methods) {
      this.#routes.push({ method, path, source, params: RoutePaths.params(path), responses })
    }
  }

  /** Literal path of the route; fs (file under routesDir) covers a missing/`string` path. */
  #path(call: ts.CallExpression, props: ts.Type, file: ts.SourceFile): string | undefined {
    const declared = this.#prop(props, 'path')
    const literal = declared?.isStringLiteral() && declared.value !== '' ? declared.value : undefined
    const sub = this.#routerSub(call)
    const fileUrl = RoutePaths.isUnder(file.fileName, this.#routesDir) ? RoutePaths.fromFile(file.fileName, this.#routesDir) : undefined
    if (sub && !sub.prefixed && fileUrl !== undefined) return RoutePaths.join(fileUrl, sub.path)
    return literal ?? fileUrl
  }

  /** `router.path('/x')` in the receiver chain: the sub-path and whether the Router has a literal prefix. */
  #routerSub(call: ts.CallExpression): { path: string, prefixed: boolean } | undefined {
    let current: ts.Expression = call.expression
    while (ts.isPropertyAccessExpression(current) || ts.isCallExpression(current)) {
      if (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression) && current.expression.name.text === 'path') {
        const routerProps = this.#symbolProperty(this.#checker.getTypeAtLocation(current.expression.expression), 'RouterProps')
        const [arg] = current.arguments
        if (routerProps && arg && ts.isStringLiteralLike(arg)) {
          const prefix = this.#prop(routerProps, 'prefix')
          return { path: arg.text, prefixed: Boolean(prefix?.isStringLiteral() && prefix.value !== '') }
        }
      }
      current = current.expression
    }
    return undefined
  }

  #methods(props: ts.Type): string[] {
    const methods = this.#prop(props, 'methods')
    const elements = methods && this.#checker.isTupleType(methods) ? this.#checker.getTypeArguments(methods as ts.TypeReference) : []
    const names = elements.flatMap((element) => element.isUnion() ? element.types : [element])
      .filter((element) => element.isStringLiteral()).map((element) => (element as ts.StringLiteralType).value.toLowerCase())
    return names.length > 0 ? [...new Set(names)] : ['get']
  }

  /** Handler responses: per `return` expression (needed for `file()`/`stream()`), otherwise from the signature. */
  #handlerResponses(call: ts.CallExpression): ResponseCandidate[] {
    const fn = this.#functionNode(call.arguments[0]!)
    const returns = fn ? this.#returnExpressions(fn) : []
    if (returns.length > 0) return returns.flatMap((expression) => this.#fromExpression(expression))
    const signature = this.#checker.getTypeAtLocation(call.arguments[0]!).getCallSignatures()[0]
    if (!signature) return []
    return this.#fromType(this.#checker.getReturnTypeOfSignature(signature), call, false)
  }

  #fromExpression(expression: ts.Expression): ResponseCandidate[] {
    const binary = this.#callsBinaryHelper(expression)
    return this.#fromType(this.#checker.getTypeAtLocation(expression), expression, binary)
  }

  /** `response.file(...)`/`.stream(...)` in the chain: the body becomes binary. */
  #callsBinaryHelper(expression: ts.Expression): boolean {
    let current: ts.Expression = expression
    while (ts.isCallExpression(current) || ts.isPropertyAccessExpression(current)) {
      if (ts.isPropertyAccessExpression(current) && ['file', 'stream'].includes(current.name.text)) return true
      current = current.expression
    }
    return false
  }

  /** Reads `getStatus()` and `[ResponseBodyMap][status]` of each union member (after `await`). */
  #fromType(type: ts.Type, node: ts.Node, binary: boolean, literalOnly = false): ResponseCandidate[] {
    const awaited = this.#checker.getAwaitedType(type) ?? type
    const members = awaited.isUnion() ? awaited.types : [awaited]
    const out: ResponseCandidate[] = []
    for (const member of members) {
      if (member.flags & ts.TypeFlags.Never) continue
      const getStatus = this.#prop(member, 'getStatus')?.getCallSignatures()[0]
      if (!getStatus) {
        // A middleware `next(...)` (context) is not a response; anything else is an invalid return.
        if (!this.#isContinue(member)) this.#warn(node, 'handler return is not AsterResponse')
        continue
      }
      const status = this.#checker.getReturnTypeOfSignature(getStatus)
      const statuses = status.isUnion() ? status.types : [status]
      for (const code of statuses) {
        const literal = code.isNumberLiteral() ? code.value : undefined
        // Without an explicit `status()` (`json(x)`/`send(x)`), the type is `number` and the runtime uses 200;
        // in a middleware short-circuit (`literalOnly`), `number` = explicit generics: not documented.
        if (literal === undefined && literalOnly) continue
        out.push({ status: literal ?? 200, body: this.#body(member, code), binary, node })
      }
    }
    return out
  }

  #isContinue(type: ts.Type): boolean {
    return this.#checker.getPropertiesOfType(type).some((property) => property.getName().startsWith('__@continueBrand@'))
  }

  #body(response: ts.Type, status: ts.Type): ts.Type | undefined {
    const map = this.#symbolProperty(response, 'ResponseBodyMap')
    const schema = map?.isUnion() ? map.types.find((member) => !(member.flags & ts.TypeFlags.Undefined)) : map
    const key = status.isNumberLiteral() ? String(status.value) : undefined
    const property = schema && key ? schema.getProperty(key) : undefined
    if (property) return this.#checker.getTypeOfSymbol(property)
    const index = schema && this.#checker.getIndexInfosOfType(schema).find((info) => info.keyType.flags & (ts.TypeFlags.Number | ts.TypeFlags.String))
    return index?.type
  }

  /**
   * Middleware short-circuits of the route (`Props['middlewares']`): 4th generic;
   * when it collapses (explicit generics, untyped `next({})`), the `onRun` of the
   * `new Middleware({...})` passed to `.use()`/`use:` in the route's own chain.
   */
  #middlewareResponses(call: ts.CallExpression, props: ts.Type): ResponseCandidate[] {
    const tuple = this.#prop(props, 'middlewares')
    if (!tuple || !this.#checker.isTupleType(tuple)) return []
    const out: ResponseCandidate[] = []
    let sources: ts.NewExpression[] | undefined
    for (const middleware of this.#checker.getTypeArguments(tuple as ts.TypeReference)) {
      const result = this.#isReference(middleware) ? this.#checker.getTypeArguments(middleware)[3] : undefined
      if (!result || result.flags & ts.TypeFlags.Never) continue
      const typed = this.#fromType(result, call, false, true)
      if (typed.length > 0) {
        out.push(...typed)
        continue
      }
      sources ??= this.#chainMiddlewares(call)
      const index = sources.findIndex((source) => this.#checker.getTypeAtLocation(source) === middleware)
      const run = index === -1 ? undefined : this.#onRun(sources.splice(index, 1)[0]!)
      if (!run) {
        this.#warn(call, `middleware short-circuit responses not inferred (${this.#checker.typeToString(middleware)})`)
        continue
      }
      for (const expression of this.#returnExpressions(run)) out.push(...this.#fromExpression(expression))
    }
    return out
  }

  #isReference(type: ts.Type): type is ts.TypeReference {
    return (type.flags & ts.TypeFlags.Object) !== 0 && ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
  }

  /** `new Middleware(...)` passed to `.use(...)` or `{ use }` in the receiver chain (following variables). */
  #chainMiddlewares(call: ts.CallExpression): ts.NewExpression[] {
    const found: ts.NewExpression[] = []
    const add = (expression: ts.Expression): void => {
      const resolved = this.#resolve(expression)
      if (ts.isArrayLiteralExpression(resolved)) resolved.elements.forEach(add)
      else if (ts.isNewExpression(resolved) && ts.isIdentifier(resolved.expression) && resolved.expression.text === 'Middleware') found.push(resolved)
    }
    const seen = new Set<ts.Node>()
    let current: ts.Expression | undefined = call.expression
    while (current && !seen.has(current)) {
      seen.add(current)
      if (ts.isCallExpression(current)) {
        if (ts.isPropertyAccessExpression(current.expression) && current.expression.name.text === 'use') current.arguments.forEach(add)
        current = current.expression
      } else if (ts.isPropertyAccessExpression(current) || ts.isParenthesizedExpression(current)) {
        current = current.expression
      } else if (ts.isNewExpression(current)) {
        const options = current.arguments?.[0]
        const use = options && ts.isObjectLiteralExpression(options)
          ? options.properties.find((property) => ts.isPropertyAssignment(property) && property.name.getText() === 'use')
          : undefined
        if (use && ts.isPropertyAssignment(use)) add(use.initializer)
        current = undefined
      } else {
        const next = this.#resolve(current)
        current = next === current ? undefined : next
      }
    }
    return found.reverse()
  }

  /** Identifier -> variable initializer (follows imports); otherwise the expression itself. */
  #resolve(expression: ts.Expression): ts.Expression {
    if (!ts.isIdentifier(expression)) return expression
    let symbol = this.#checker.getSymbolAtLocation(expression)
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = this.#checker.getAliasedSymbol(symbol)
    const declaration = symbol?.valueDeclaration
    return declaration && ts.isVariableDeclaration(declaration) && declaration.initializer ? declaration.initializer : expression
  }

  /** `onRun` (method or function) of the `new Middleware({...})` options. */
  #onRun(node: ts.NewExpression): ts.FunctionLikeDeclaration | undefined {
    const options = node.arguments?.[0]
    const onRun = options && ts.isObjectLiteralExpression(options)
      ? options.properties.find((property) => property.name && ts.isIdentifier(property.name) && property.name.text === 'onRun')
      : undefined
    if (!onRun) return undefined
    return ts.isMethodDeclaration(onRun) ? onRun : ts.isPropertyAssignment(onRun) ? this.#functionNode(onRun.initializer) : undefined
  }

  /** Handler function node: literal (arrow/function) or resolved identifier. */
  #functionNode(expression: ts.Expression): ts.FunctionLikeDeclaration | undefined {
    if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return expression
    if (!ts.isIdentifier(expression)) return undefined
    let symbol = this.#checker.getSymbolAtLocation(expression)
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = this.#checker.getAliasedSymbol(symbol)
    const declaration = symbol?.valueDeclaration
    if (!declaration) return undefined
    if (ts.isFunctionDeclaration(declaration)) return declaration
    if (ts.isVariableDeclaration(declaration) && declaration.initializer) return this.#functionNode(declaration.initializer)
    return undefined
  }

  /** Expressions returned by the function (without descending into nested functions), with `?:` split into branches. */
  #returnExpressions(fn: ts.Node): ts.Expression[] {
    const body = (fn as ts.FunctionLikeDeclaration).body
    if (!body) return []
    if (!ts.isBlock(body)) return this.#branches(body)
    const out: ts.Expression[] = []
    const walk = (node: ts.Node): void => {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return
      if (ts.isReturnStatement(node) && node.expression) out.push(...this.#branches(node.expression))
      ts.forEachChild(node, walk)
    }
    ts.forEachChild(body, walk)
    return out
  }

  #branches(expression: ts.Expression): ts.Expression[] {
    if (ts.isParenthesizedExpression(expression) || ts.isAwaitExpression(expression)) return this.#branches(expression.expression)
    if (ts.isConditionalExpression(expression)) return [...this.#branches(expression.whenTrue), ...this.#branches(expression.whenFalse)]
    return [expression]
  }

  /** Groups by status; a repeated status with different bodies becomes `anyOf`. */
  #responses(candidates: ResponseCandidate[]): Record<string, JsonSchema> {
    const byStatus = new Map<number, JsonSchema[]>()
    const seen = new Set<string>()
    for (const { status, body, binary, node } of candidates) {
      const warn = (message: string): void => this.#warn(node, message)
      if (!body && !binary) warn(`could not read body for status ${status} (emitted as {})`)
      const schema = binary ? SchemaWriter.binary() : body ? this.#writer.write(body, warn, `${status} body`) : {}
      const key = `${status}:${JSON.stringify(schema)}`
      if (seen.has(key)) continue
      seen.add(key)
      byStatus.set(status, [...(byStatus.get(status) ?? []), schema])
    }
    const out: Record<string, JsonSchema> = {}
    for (const status of [...byStatus.keys()].sort((a, b) => a - b)) {
      const schemas = byStatus.get(status)!
      out[status] = schemas.length === 1 ? schemas[0]! : { anyOf: schemas }
    }
    return out
  }
}
