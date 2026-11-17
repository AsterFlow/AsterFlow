// Executa `bun test --coverage` e valida a cobertura AGREGADA do projeto.
// O threshold nativo do Bun é por arquivo; este gate usa o total de "All files".
// Uso: bun run scripts/check-coverage.ts

import { spawnSync } from 'node:child_process'

const THRESHOLD = 80

const result = spawnSync('bun', ['test', '--coverage', 'test'], { encoding: 'utf-8' })
const output = `${result.stdout ?? ''}${result.stderr ?? ''}`

process.stdout.write(output)

if (result.status !== 0) {
  process.exit(result.status ?? 1)
}

// eslint-disable-next-line no-control-regex
const plain = output.replace(/\x1b\[[0-9;]*m/g, '')
const summary = plain.match(/^All files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)/m)

if (!summary) {
  console.error('Não foi possível ler a linha "All files" do relatório de cobertura.')
  process.exit(1)
}

const functions = Number(summary[1])
const lines = Number(summary[2])

if (functions < THRESHOLD || lines < THRESHOLD) {
  console.error(
    `Cobertura abaixo de ${THRESHOLD}%: funções ${functions.toFixed(2)}%, linhas ${lines.toFixed(2)}%.`
  )
  process.exit(1)
}

console.log(`Cobertura OK: funções ${functions.toFixed(2)}%, linhas ${lines.toFixed(2)}% (>= ${THRESHOLD}%).`)
