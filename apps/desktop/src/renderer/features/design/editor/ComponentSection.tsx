import type { DesignComponentProperty } from '@watchtower/shared/schemas/design-library'
import { Component, Ellipsis, Plus } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Switch } from '@/renderer/components/ui/switch'

import { NameForm, NamePopover } from '../library/NamePopover'
import type { CanvasPlace } from './canvas-commands'
import type { PropertyKind } from './component-commands'
import { Section, TextField } from './fields'
import { type InstanceActions, useInstance } from './use-components'

/** What the selected instance takes from its component, and how to change either. */
export function ComponentSection({ place }: { readonly place: CanvasPlace }) {
  const instance = useInstance(place)
  if (!instance) return null
  const { component, properties, inner } = instance
  if (!component)
    return (
      <Section title="Component" action={<Menu instance={instance} />}>
        <p className="text-muted-foreground text-xs">This component was deleted. The layer keeps its look.</p>
      </Section>
    )
  return (
    <Section title="Component" action={<Menu instance={instance} />}>
      <button
        type="button"
        className="focus-visible:ring-ring flex min-w-0 items-center gap-2 rounded-sm text-left text-xs outline-none focus-visible:ring-2"
        disabled={!inner}
        onClick={instance.select}
      >
        <Component aria-hidden className="text-primary size-3.5 shrink-0" />
        <span className="truncate">{inner ? `Part of ${component.name}` : component.name}</span>
      </button>
      {instance.outdated && <Notice text="The component has changed." action="Update" onClick={instance.update} />}
      {!instance.outdated && instance.changed && (
        <Notice text="Changed here only." action="Update component" onClick={instance.push} />
      )}
      {!inner &&
        properties?.map(property => (
          <Property key={property.name} property={property} instance={instance} disabled={instance.outdated} />
        ))}
      {!instance.outdated && properties && (
        <AddProperty instance={instance} taken={properties.map(({ name }) => name)} />
      )}
    </Section>
  )
}

function Notice({
  text,
  action,
  onClick,
}: {
  readonly text: string
  readonly action: string
  readonly onClick: () => void
}) {
  return (
    <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
      {text}
      <Button type="button" variant="outline" size="xs" onClick={onClick}>
        {action}
      </Button>
    </div>
  )
}

function Menu({ instance }: { readonly instance: InstanceActions }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button type="button" variant="ghost" size="icon-xs" aria-label="Component actions" />}
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuItem disabled={!instance.changed} onClick={instance.reset}>
          Reset to the component
        </DropdownMenuItem>
        <DropdownMenuItem onClick={instance.detach}>Detach from the component</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Property({
  property,
  instance,
  disabled,
}: {
  readonly property: DesignComponentProperty
  readonly instance: InstanceActions
  readonly disabled: boolean
}) {
  return (
    <div className="flex min-h-7 items-center gap-2 text-xs">
      <span className="text-muted-foreground w-20 shrink-0 truncate" title={property.name}>
        {property.name}
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {property._tag === 'text' && (
          <TextField
            name={property.name}
            value={property.value}
            onChange={value => instance.set({ ...property, value })}
          />
        )}
        {property._tag === 'toggle' && (
          <Switch
            aria-label={property.name}
            checked={property.value}
            onCheckedChange={value => instance.set({ ...property, value })}
          />
        )}
        {property._tag === 'variant' && (
          <>
            <Select
              value={property.value}
              onValueChange={value => {
                if (value !== null) instance.set({ ...property, value })
              }}
            >
              <SelectTrigger size="sm" aria-label={property.name} className="w-full min-w-0 rounded-md px-2 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {property.options.map(option => (
                  <SelectItem key={option} value={option}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!disabled && (
              <NamePopover
                trigger={
                  <Button type="button" variant="ghost" size="icon-xs" aria-label={`Add an option to ${property.name}`}>
                    <Plus />
                  </Button>
                }
                title={`New option of ${property.name}`}
                placeholder="quiet"
                action="Add"
                taken={property.options}
                onName={option => instance.addVariant(property.name, option)}
              />
            )}
          </>
        )}
      </div>
    </div>
  )
}

type Choice = PropertyKind | 'variant'

const CHOICES: Readonly<Record<Choice, { readonly label: string; readonly placeholder: string }>> = {
  text: { label: 'Its words', placeholder: 'label' },
  toggle: { label: 'Whether it shows', placeholder: 'icon' },
  slot: { label: 'What it holds', placeholder: 'content' },
  variant: { label: 'Variant', placeholder: 'tone' },
}

/** For the whole component a variant, for a layer in it what each instance may choose about that layer. */
function AddProperty({ instance, taken }: { readonly instance: InstanceActions; readonly taken: readonly string[] }) {
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<Choice | null>(null)
  const [variant, setVariant] = useState<string | null>(null)
  const { inner } = instance
  if (inner?.bound) return null
  const choices: readonly Choice[] = !inner ? ['variant'] : inner.text ? ['text', 'toggle'] : ['toggle', 'slot']
  const [only] = choices
  const chosen = kind ?? (choices.length === 1 ? only : null) ?? null
  const close = () => {
    setOpen(false)
    setKind(null)
    setVariant(null)
  }
  return (
    <Popover open={open} onOpenChange={next => (next ? setOpen(true) : close())}>
      <PopoverTrigger
        render={
          <Button type="button" variant="ghost" size="xs" className="text-muted-foreground -ml-2 w-fit">
            <Plus data-icon="inline-start" />
            {inner ? 'Let each copy choose' : 'Add a variant'}
          </Button>
        }
      />
      <PopoverContent align="start" className="w-60">
        {chosen === null &&
          choices.map(choice => (
            <Button
              key={choice}
              type="button"
              variant="ghost"
              size="sm"
              className="justify-start"
              onClick={() => setKind(choice)}
            >
              {CHOICES[choice].label}
            </Button>
          ))}
        {chosen !== null && variant === null && (
          <>
            <p className="text-muted-foreground text-xs">
              {chosen === 'variant'
                ? 'What changes, such as tone or size.'
                : `${CHOICES[chosen].label}, under this name.`}
            </p>
            <NameForm
              title="Name of the property"
              placeholder={CHOICES[chosen].placeholder}
              action={chosen === 'variant' ? 'Next' : 'Add'}
              taken={taken}
              onName={name => {
                if (chosen === 'variant') setVariant(name)
                else {
                  instance.addProperty(chosen, name)
                  close()
                }
              }}
            />
          </>
        )}
        {variant !== null && (
          <>
            <p className="text-muted-foreground text-xs">
              The first option is the component as it is. Name the second one; this copy shows it, ready to be changed.
            </p>
            <NameForm
              key="option"
              title={`Second option of ${variant}`}
              placeholder="quiet"
              action="Add"
              taken={['default']}
              onName={option => {
                instance.addVariant(variant, option)
                close()
              }}
            />
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
