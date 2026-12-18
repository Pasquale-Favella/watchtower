import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { dependencyRoot } from '@/platform/electron/main/dependency-root'

const workspace = join('/', 'checkout')
const appPath = join(workspace, 'apps', 'desktop')
const inWorkspace = (path: string) => path === join(workspace, 'pnpm-workspace.yaml')

describe('dependency root', () => {
  it('is the app itself once packaged, whatever lies above the install', () => {
    expect(dependencyRoot(appPath, true, inWorkspace)).toBe(appPath)
  })

  it('is the pnpm workspace root in a development checkout', () => {
    expect(dependencyRoot(appPath, false, inWorkspace)).toBe(workspace)
  })

  it('falls back to the app when no workspace contains it', () => {
    expect(dependencyRoot(appPath, false, () => false)).toBe(appPath)
  })
})
