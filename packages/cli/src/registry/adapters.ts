import type { AdapterDefinition } from '../types/registry'

export const ADAPTER_REGISTRY: Record<string, AdapterDefinition> = {
  bun: {
    id: 'bun',
    label: 'Bun (native Bun.serve)',
    dependencies: {},
    devDependencies: {},
    imports: [],
    driverExpression: 'adapters.bun',
    preamble: null,
    runCommand: 'bun',
    listenCall: `({ port: Number(process.env.PORT ?? 3333) }, (err) => {
    if (err) {
      console.error(err)
      process.exit(1)
    }
    console.log(\`Server listening on http://localhost:\${process.env.PORT ?? 3333}\`)
  })`
  },
  node: {
    id: 'node',
    label: 'Node.js (native http)',
    dependencies: {},
    devDependencies: {},
    imports: [],
    driverExpression: 'adapters.node',
    preamble: null,
    runCommand: 'node',
    listenCall: `({ port: Number(process.env.PORT ?? 3333) }, (err) => {
    if (err) {
      console.error(err)
      process.exit(1)
    }
    console.log(\`Server listening on http://localhost:\${process.env.PORT ?? 3333}\`)
  })`
  },
  express: {
    id: 'express',
    label: 'Express',
    dependencies: { express: '^5.1.0' },
    // express ships no declarations.
    devDependencies: { '@types/express': '^5.0.6' },
    imports: ['import express from \'express\''],
    driverExpression: 'adapters.express',
    preamble: 'const server = express()',
    runCommand: 'node',
    listenCall: `(server, Number(process.env.PORT ?? 3333), () => {
    console.log(\`Server listening on http://localhost:\${process.env.PORT ?? 3333}\`)
  })`
  },
  fastify: {
    id: 'fastify',
    label: 'Fastify',
    dependencies: { fastify: '^5.12.1' },
    devDependencies: {},
    imports: ['import fastify from \'fastify\''],
    driverExpression: 'adapters.fastify',
    preamble: 'const server = fastify()',
    runCommand: 'node',
    listenCall: `(server, { port: Number(process.env.PORT ?? 3333) }, (err) => {
    if (err) {
      console.error(err)
      process.exit(1)
    }
    console.log(\`Server listening on http://localhost:\${process.env.PORT ?? 3333}\`)
  })`
  }
}

export const ADAPTER_IDS = Object.keys(ADAPTER_REGISTRY)
