import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { SegTabs } from '../src/renderer/components/blocks/SegTabs.js'
import {
  SettingsRow,
  SettingsRowContent,
  SettingsRowControl,
  SettingsRowLabel,
  SettingsSection,
} from '../src/renderer/features/settings/settings-row.js'

const OPTIONS = [
  { value: 'csv', label: 'CSV' },
  { value: 'json', label: 'JSON' },
]

function tabs(markup: string): Array<{ label: string; selected: boolean }> {
  return [...markup.matchAll(/<button[^>]*role="tab"[^>]*aria-selected="(true|false)"[^>]*>([^<]*)<\/button>/g)].map(
    match => ({ label: match[2] ?? '', selected: match[1] === 'true' }),
  )
}

describe('SegTabs', () => {
  it('renders a labelled tablist of buttons with the current value selected', () => {
    const markup = renderToStaticMarkup(
      createElement(SegTabs, { options: OPTIONS, value: 'json', onChange: () => {}, 'aria-label': 'Format' }),
    )

    expect(markup).toMatch(/role="tablist"[^>]*data-variant="segmented"[^>]*aria-label="Format"/)
    expect(tabs(markup)).toEqual([
      { label: 'CSV', selected: false },
      { label: 'JSON', selected: true },
    ])
    // Base UI's composite list owns roving focus: the active tab is the composite item arrow keys start from.
    expect(markup).toMatch(/aria-selected="true"[^>]*data-composite-item-active=""/)
  })
})

describe('SettingsRow', () => {
  it('labels its control and lays out inline by default', () => {
    const markup = renderToStaticMarkup(
      createElement(
        SettingsSection,
        { title: 'Pull requests', children: null },
        createElement(
          SettingsRow,
          null,
          createElement(
            SettingsRowContent,
            null,
            createElement(SettingsRowLabel, { htmlFor: 'merge-method' }, 'Default merge method'),
          ),
          createElement(SettingsRowControl, null, createElement('input', { id: 'merge-method' })),
        ),
      ),
    )

    expect(markup).toContain('aria-label="Pull requests"')
    expect(markup).toMatch(
      /<div role="group" data-slot="settings-row" data-orientation="horizontal"[^>]*data-layout="inline"/,
    )
    expect(markup).toMatch(/<label[^>]*for="merge-method"[^>]*>Default merge method<\/label>/)
  })

  it('stacks the control under its text with the stacked layout', () => {
    const markup = renderToStaticMarkup(createElement(SettingsRow, { layout: 'stacked' }))

    expect(markup).toMatch(/data-slot="settings-row" data-orientation="vertical"[^>]*data-layout="stacked"/)
  })
})
