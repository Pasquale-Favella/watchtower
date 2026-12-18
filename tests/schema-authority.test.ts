import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'
import { expect, it } from 'vitest'
import { parse, parseAllDocuments } from 'yaml'

const repository = fileURLToPath(new URL('..', import.meta.url))
const workspacePackages = ['apps', 'packages'].flatMap(group =>
  readdirSync(join(repository, group), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join(group, entry.name)),
)

it('keeps Watchtower contracts free of Zod imports and direct dependencies', () => {
  const imports: string[] = []
  const roots = [
    'tests',
    'scripts',
    ...workspacePackages.flatMap(dir => ['src', 'tests', 'scripts', 'e2e'].map(sub => join(dir, sub))),
  ]
  for (const root of roots.map(dir => join(repository, dir)).filter(dir => existsSync(dir))) {
    for (const relative of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(relative)) continue
      const file = join(root, relative)
      const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node): void => {
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          /^zod(?:\/|$)/.test(node.moduleSpecifier.text)
        ) {
          imports.push(`${file}: ${node.moduleSpecifier.text}`)
        }
        if (
          ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
          node.arguments[0] &&
          ts.isStringLiteral(node.arguments[0]) &&
          /^zod(?:\/|$)/.test(node.arguments[0].text)
        ) {
          imports.push(`${file}: ${node.arguments[0].text}`)
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
  }
  expect(imports).toEqual([])

  const manifests = ['.', ...workspacePackages].map(dir =>
    JSON.parse(readFileSync(join(repository, dir, 'package.json'), 'utf8')),
  )
  // pnpm keeps its own pinned version in a leading lockfile document.
  const lockImporters = parseAllDocuments(readFileSync(join(repository, 'pnpm-lock.yaml'), 'utf8')).flatMap(document =>
    Object.values((document.toJS() as { importers?: Record<string, unknown> }).importers ?? {}),
  )
  const workspace = parse(readFileSync(join(repository, 'pnpm-workspace.yaml'), 'utf8'))
  expect(Object.keys(workspace.catalog ?? {})).not.toContain('zod')
  for (const declarations of [...manifests, ...lockImporters]) {
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      expect(Object.keys(declarations[field] ?? {})).not.toContain('zod')
    }
  }
})
