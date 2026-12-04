import { describe, expect, it } from 'vitest'

import { plainTitleText, repairCutTitle, taskTitleFromPrompt } from '@/shared/lib/task-title.js'

describe('task titles', () => {
  it('shows references by their labels before cutting the title', () => {
    const pullRequest =
      '[#184 feat(settings): rebuild the Appearance section with theme cards, accent colour and reduce motion](C:/x/prompt-references/abc/pull-request-184.md)'
    const title = taskTitleFromPrompt(`cosa dice questa ${pullRequest} e poi?`)
    expect(title.startsWith('cosa dice questa #184 feat(settings): rebuild the Appearance section')).toBe(true)
    expect(title).not.toContain('[')
    expect(title).toHaveLength(100)
    expect(taskTitleFromPrompt('Ask [hi](watchtower-chat://t/c) now')).toBe('Ask hi now')
    expect(plainTitleText('see [a\\]b](x.md)')).toBe('see a]b')
  })

  it('keeps text that only looks like the start of a link', () => {
    expect(taskTitleFromPrompt('[WIP] parser')).toBe('[WIP] parser')
    expect(taskTitleFromPrompt('Fix [the parser')).toBe('Fix [the parser')
  })

  it('repairs a stored title cut in the middle of a link only when it reached the cut', () => {
    const cut = 'cosa dice questa [#184 feat(settings): rebuild the Appearance section with theme cards, accent colou'
    expect(cut).toHaveLength(100)
    expect(repairCutTitle(cut, 100)).toBe(
      'cosa dice questa #184 feat(settings): rebuild the Appearance section with theme cards, accent colou',
    )
    expect(repairCutTitle('Review [#2 fix](C:/very/long/pa'.padEnd(80, 'x').slice(0, 31), 31)).toBe('Review #2 fix')
    expect(repairCutTitle('Fix [the parser', 100)).toBe('Fix [the parser')
    expect(repairCutTitle('Ask [hi](watchtower-chat://t/c)', 100)).toBe('Ask hi')
  })
})
