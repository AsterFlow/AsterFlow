import { expect, test } from 'bun:test'

test('all runtime source modules load', async () => {
  await Promise.all([
    import('../core/src/index'),
    import('../packages/adapter/src/index'),
    import('../packages/request/src/index'),
    import('../packages/response/src/index'),
    import('../packages/router/src/index'),
    import('../packages/plugin/src/index'),
    import('../plugins/fs/src/index'),
    import('../plugins/multipart/src/index'),
    import('../packages/cli/src/commands/add'),
    import('../packages/cli/src/commands/generate'),
    import('../packages/cli/src/commands/init'),
    import('../packages/cli/src/commands/list'),
    import('../packages/cli/src/generators/appEntry'),
    import('../packages/cli/src/generators/packageJson'),
    import('../packages/cli/src/generators/routes'),
    import('../packages/cli/src/helpers/copyTemplate'),
    import('../packages/cli/src/helpers/git'),
    import('../packages/cli/src/helpers/isFolderEmpty'),
    import('../packages/cli/src/helpers/isWriteable'),
    import('../packages/cli/src/helpers/npmVersion'),
    import('../packages/cli/src/helpers/validateProjectName'),
    import('../packages/cli/src/registry/adapters'),
    import('../packages/cli/src/registry/plugins'),
    import('../packages/cli/src/registry/templates'),
    import('../packages/cli/src/utils/log'),
    import('../packages/cli/src/utils/packageManager')
  ])

  expect(true).toBe(true)
})
