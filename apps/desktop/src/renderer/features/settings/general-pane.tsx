import { Button } from '@/renderer/components/ui/button'
import { Card } from '@/renderer/components/ui/card'
import { Separator } from '@/renderer/components/ui/separator'
import { Switch } from '@/renderer/components/ui/switch'
import { AboutSection } from '@/renderer/features/settings/AboutSection'
import { AccentPicker, ThemePicker } from '@/renderer/features/settings/appearance-parts'
import { NotificationsSection } from '@/renderer/features/settings/NotificationsSection'
import { PaneHeader } from '@/renderer/features/settings/pane-parts'
import { useAppearanceSettingsStore } from '@/renderer/features/settings/use-appearance-settings-store'
import { accentOption } from '@/renderer/platform/lib/appearance'
import { isBrowser } from '@/renderer/platform/lib/browser-api'

function SectionHeading({
  title,
  description,
  aside,
}: {
  readonly title: string
  readonly description: string
  readonly aside?: string
}): React.JSX.Element {
  return (
    <div className="mb-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-foreground text-[12.5px] font-medium">{title}</h3>
        {aside && <span className="text-muted-foreground text-[11px]">{aside}</span>}
      </div>
      <p className="text-muted-foreground mt-0.5 text-[11px]">{description}</p>
    </div>
  )
}

export function GeneralPane(): React.JSX.Element {
  const { appearance, dark, systemDark, systemReducedMotion, isDefault, setAppearance, resetAppearance } =
    useAppearanceSettingsStore()

  return (
    <div className="flex max-w-lg flex-col gap-6">
      <div className="flex items-start justify-between gap-3">
        <PaneHeader title="Appearance" subtitle="Customise how Watchtower looks on this device." />
        <Button type="button" variant="ghost" size="xs" disabled={isDefault} onClick={resetAppearance}>
          Reset
        </Button>
      </div>

      {isBrowser() && <NotificationsSection />}

      <section>
        <SectionHeading
          title="Theme"
          description={
            appearance.theme === 'system'
              ? `Follows your device setting, currently ${systemDark ? 'dark' : 'light'}.`
              : 'Pick a theme, or follow your device setting.'
          }
        />
        <ThemePicker value={appearance.theme} accent={appearance.accent} onChange={theme => setAppearance({ theme })} />
      </section>

      <section>
        <SectionHeading
          title="Accent colour"
          description="Used for buttons, links, selections and focus rings."
          aside={accentOption(appearance.accent).label}
        />
        <AccentPicker value={appearance.accent} dark={dark} onChange={accent => setAppearance({ accent })} />
      </section>

      <section>
        <SectionHeading title="Accessibility" description="Fine-tune motion across the app." />
        <Card className="flex-row items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <label htmlFor="appearance-reduce-motion" className="text-foreground text-[12.5px] font-medium">
              Reduce motion
            </label>
            <p id="appearance-reduce-motion-help" className="text-muted-foreground mt-0.5 text-[11px] leading-snug">
              {systemReducedMotion
                ? 'Your device already asks for less motion, so this is on.'
                : 'Turn off animated transitions, entrances and shimmer.'}
            </p>
          </div>
          <Switch
            id="appearance-reduce-motion"
            aria-describedby="appearance-reduce-motion-help"
            checked={systemReducedMotion || appearance.reduceMotion}
            disabled={systemReducedMotion}
            onCheckedChange={reduceMotion => setAppearance({ reduceMotion })}
          />
        </Card>
      </section>

      <Separator />

      <AboutSection />
    </div>
  )
}
