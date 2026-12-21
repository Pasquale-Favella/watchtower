/** One file's section of a multi-file unified diff (`diff --git a/x b/x` headers), found by its new or old path. */
export function patchForPath(diff: string, path: string): string | null {
  const sections = diff.split(/^(?=diff --git )/m)
  for (const section of sections) {
    if (!section.startsWith('diff --git ')) continue
    const newPath = /^\+\+\+ (?:b\/)?(.+?)\t?$/m.exec(section)?.[1]
    const oldPath = /^--- (?:a\/)?(.+?)\t?$/m.exec(section)?.[1]
    const renamed = /^rename to (.+)$/m.exec(section)?.[1]
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(section)
    const candidates = [newPath, oldPath, renamed, header?.[1], header?.[2]].filter(
      (value): value is string => value !== undefined && value !== '/dev/null',
    )
    if (candidates.includes(path)) return section.replace(/\n$/, '')
  }
  return null
}

/** Every file a multi-file unified diff touches, with its added and removed line counts. */
export function filesInDiff(
  diff: string,
): readonly { readonly path: string; readonly additions: number; readonly deletions: number }[] {
  const files: { path: string; additions: number; deletions: number }[] = []
  for (const section of diff.split(/^(?=diff --git )/m)) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(section)
    if (!header?.[2]) continue
    let additions = 0
    let deletions = 0
    let inHunk = false
    for (const line of section.split('\n')) {
      if (line.startsWith('@@')) inHunk = true
      else if (inHunk && line.startsWith('+')) additions += 1
      else if (inHunk && line.startsWith('-')) deletions += 1
    }
    files.push({ path: header[2], additions, deletions })
  }
  return files
}
