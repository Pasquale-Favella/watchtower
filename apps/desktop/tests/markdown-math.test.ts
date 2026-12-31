import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { Markdown } from '@/renderer/components/markdown/Markdown'

function render(children: string): string {
  return renderToStaticMarkup(createElement(Markdown, { children }))
}

describe('dollars in agent replies', () => {
  it.each([
    'It costs $5 today and $10 tomorrow.',
    'Between $1.20-$3.40 per run.',
    'Pay $ 5 or $ 10.',
    'Spend fell ($1,200)/($900).',
    'From $5 on Monday\nto $10 on Friday.',
  ])('keeps the amounts in %j as written', text => {
    const markup = render(text)
    expect(markup).not.toContain('katex')
    expect(markup).toContain(text)
  })

  it('keeps formatting between amounts', () => {
    const markup = render('**$5** before, **$10** after')
    expect(markup).not.toContain('katex')
    expect(markup).toMatch(/>\$5<.*>\$10</)
  })

  it('keeps code with a dollar after an amount', () => {
    const markup = render('It costs $5 a month. Set `$HOME` first.')
    expect(markup).not.toContain('katex')
    expect(markup).toContain('It costs $5 a month. Set ')
    expect(markup).toContain('>$HOME</')
  })

  it.each(['The energy is $E = mc^2$.', 'The $n$th term', 'Take $5x$ and $x$.', 'Also $$a + 5$$ inline.', '$$\na\n$$'])(
    'still renders the formulas in %j',
    text => {
      expect(render(text)).toContain('class="katex"')
    },
  )

  it('renders a formula that follows an amount', () => {
    const markup = render('For $5 you get $x^2$ units.')
    expect(markup).toContain('For $5 you get ')
    expect(markup.match(/class="katex"/g)).toHaveLength(1)
  })
})
