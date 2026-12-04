interface PublishBody {
  name: string
  'dist-tags': Record<string, string>
  versions: Record<string, unknown>
  _attachments: Record<string, { data: string }>
}

interface PackageDocument {
  name: string
  'dist-tags': Record<string, string>
  versions: Record<string, unknown>
}

interface StoredPackage {
  document: PackageDocument
  tarballs: Map<string, Uint8Array<ArrayBuffer>>
}

/**
 * npm registry in memory, for rehearsing a release: accepts `npm publish` and serves
 * `npm install`. What is published here is added to what `upstream` has, which is
 * only read.
 */
export class LocalRegistry {
  /** Accepted publishes, in order, as `name@version`. */
  readonly published: string[] = []
  /** Packages whose publish is refused, to rehearse a failure in the middle. */
  readonly refused = new Set<string>()
  /** Packages served strictly from memory (never read from `upstream`, so an already-published version does not shadow the rehearsal). */
  readonly shadowed = new Set<string>()

  private readonly packages = new Map<string, StoredPackage>()
  private readonly server: Bun.Server<undefined>

  /** @param upstream - Registry with the packages that already exist; none when omitted. */
  constructor(private readonly upstream?: string) {
    this.server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (request) => this.handle(request) })
  }

  get url(): string {
    return `http://127.0.0.1:${this.server.port}`
  }

  /** Variables that make npm use this registry with a token it accepts. */
  get env(): Record<string, string> {
    return { npm_config_registry: this.url, [`npm_config_//127.0.0.1:${this.server.port}/:_authToken`]: 'local' }
  }

  /** @returns Dist-tags of a package published here. */
  tags(name: string): Record<string, string> {
    const stored = this.packages.get(name)
    return stored ? LocalRegistry.merge(stored.document)['dist-tags'] : {}
  }

  /** Adds a version without a tarball, as if it had been published before. */
  seed(name: string, version: string, tag = 'latest'): void {
    this.store(name, { [version]: { name, version, dist: {} } }, { [tag]: version })
  }

  async close(): Promise<void> {
    await this.server.stop(true)
  }

  private async handle(request: Request): Promise<Response> {
    const path = decodeURIComponent(new URL(request.url).pathname.slice(1))
    if (request.method === 'PUT') return this.publish(await request.json() as PublishBody)
    if (request.method !== 'GET') return Response.json({}, { status: 404 })

    const [name = '', file] = path.split('/-/')
    const stored = this.packages.get(name)
    const tarball = file && stored?.tarballs.get(file.split('/').at(-1)!)
    if (tarball) return new Response(tarball)
    if (this.shadowed.has(name)) {
      return stored && file === undefined
        ? Response.json(LocalRegistry.merge(stored.document))
        : Response.json({ error: 'not found' }, { status: 404 })
    }

    const answer = this.upstream
      ? await fetch(`${this.upstream}/${path.replace(/^(@[^/]+)\//, '$1%2f')}`, { headers: { accept: request.headers.get('accept') ?? '*/*' } })
      : Response.json({ error: 'not found' }, { status: 404 })
    if (stored && file === undefined) {
      return Response.json(LocalRegistry.merge(stored.document, answer.ok ? await answer.json() as PackageDocument : undefined))
    }
    return new Response(await answer.arrayBuffer(), { status: answer.status, headers: { 'content-type': answer.headers.get('content-type') ?? 'application/json' } })
  }

  /** Like npm, gives `latest` to the first version of a package, whatever tag it was published with. */
  private static merge(local: PackageDocument, upstream?: PackageDocument): PackageDocument {
    const versions = { ...upstream?.versions, ...local.versions }
    const tags = { latest: Object.keys(versions)[0]!, ...upstream?.['dist-tags'], ...local['dist-tags'] }
    return { name: local.name, versions, 'dist-tags': tags }
  }

  private publish({ name, versions, _attachments, 'dist-tags': tags }: PublishBody): Response {
    const [version] = Object.keys(versions) as [string]
    if (this.refused.has(name)) return Response.json({ error: `publishing ${name} is refused` }, { status: 403 })
    if (this.packages.get(name)?.document.versions[version]) {
      return Response.json({ error: `You cannot publish over the previously published versions: ${version}.` }, { status: 403 })
    }

    const { tarballs } = this.store(name, versions, tags)
    for (const [file, { data }] of Object.entries(_attachments)) {
      tarballs.set(file.split('/').at(-1)!, Uint8Array.fromBase64(data))
    }
    this.published.push(`${name}@${version}`)
    return Response.json({ ok: true }, { status: 201 })
  }

  private store(name: string, versions: Record<string, unknown>, tags: Record<string, string>): StoredPackage {
    const stored = this.packages.get(name) ?? { document: { name, 'dist-tags': {}, versions: {} }, tarballs: new Map() }
    Object.assign(stored.document.versions, versions)
    Object.assign(stored.document['dist-tags'], tags)
    this.packages.set(name, stored)
    return stored
  }
}
