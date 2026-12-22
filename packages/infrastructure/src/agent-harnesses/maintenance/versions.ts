const SEMVER = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/

export function parseVersion(output: string): string | null {
  const match = SEMVER.exec(output)
  return match ? match[0] : null
}

/** A prerelease sorts before its release; unparsable input compares equal. */
export function compareVersions(a: string, b: string): number {
  const left = SEMVER.exec(a)
  const right = SEMVER.exec(b)
  if (!left || !right) return 0
  for (const index of [1, 2, 3]) {
    const delta = Number(left[index]) - Number(right[index])
    if (delta !== 0) return delta
  }
  const [leftPre, rightPre] = [left[4], right[4]]
  if (leftPre === rightPre) return 0
  if (leftPre === undefined) return 1
  if (rightPre === undefined) return -1
  return leftPre.localeCompare(rightPre, 'en', { numeric: true })
}

export function supportsPnpmAllowBuild(version: string | null): boolean {
  return version !== null && compareVersions(version, '10.4.0') >= 0
}
