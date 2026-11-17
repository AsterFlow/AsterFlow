import { readFile } from 'fs/promises'
import { glob } from 'glob'
import { join, relative } from 'path'
import { isInternal, readPublishedPackages, repoRoot, type PackageManifest } from './utils'

const CLI = '\x1b[34mCLI\x1b[0m'

interface CheckResult {
  pkgPath: string
  name: string
  issues: string[]
}

async function checkWorkspaces(): Promise<void> {
  console.log(`${CLI} Checking workspace: protocol compliance...`)

  const packagePaths = await glob(['packages/*/', 'plugins/*/', 'core', 'example', 'benchmark'])
  const results: CheckResult[] = []

  for (const pkgPath of packagePaths) {
    let content: string
    try {
      content = await readFile(join(pkgPath, 'package.json'), 'utf-8')
    } catch {
      continue
    }

    const pkg: PackageManifest = JSON.parse(content)
    const issues: string[] = []

    for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
      for (const [depName, depVersion] of Object.entries(pkg[field] ?? {})) {
        const usesWorkspace = depVersion.startsWith('workspace:')
        if (!isInternal(depName)) {
          if (usesWorkspace) issues.push(`${field}.${depName}: external package "${depName}" should not use workspace:`)
        } else if (!usesWorkspace) {
          // @asterflow/url-parser é publicado à parte no npm, fora do monorepo
          if (depName !== '@asterflow/url-parser') issues.push(`${field}.${depName}: "${depVersion}" should be "workspace:<relative path>"`)
        } else if (!depVersion.startsWith('workspace:../')) {
          issues.push(`${field}.${depName}: "${depVersion}" unexpected workspace path (expected ../ relative)`)
        }
      }
    }

    if (issues.length > 0) {
      results.push({ pkgPath, name: pkg.name, issues })
    } else {
      console.log(`${CLI} ✅ ${pkg.name} (${pkgPath}) OK`)
    }
  }

  if (results.length > 0) {
    console.error(`\n\x1b[31m${CLI} Found workspace protocol issues:\x1b[0m`)
    for (const r of results) {
      console.error(`\n  \x1b[33m${r.name} (${r.pkgPath}):\x1b[0m`)
      for (const issue of r.issues) {
        console.error(`    - ${issue}`)
      }
    }
    console.error('\n\x1b[31mFix: use workspace:<relative path> e.g. "workspace:../router" or "workspace:../../core"\x1b[0m')
    process.exit(1)
  } else {
    console.log(`\n${CLI} ✅ All workspaces use correct workspace: protocol`)
  }

  const published = readPublishedPackages()
  const leaks = published.filter(({ manifest }) => JSON.stringify(manifest).includes('workspace:'))
  for (const { path } of leaks) {
    console.error(`\x1b[31mPublish leak:\x1b[0m ${relative(repoRoot, path)}/package.json still contains workspace:`)
  }
  if (leaks.length > 0) {
    console.error('\x1b[31mBuild output still contains workspace: - run build to fix\x1b[0m')
    process.exit(1)
  } else if (published.length > 0) {
    console.log(`${CLI} ✅ No workspace: leaks in publish/ (${published.length} packages)`)
  }
}

checkWorkspaces().catch((err) => {
  console.error(err)
  process.exit(1)
})
