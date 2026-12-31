import {
  type DesignComponent,
  type DesignComponentProperty,
  propertyLabel,
} from '@watchtower/shared/schemas/design-library'
import { Component, Ellipsis, Plus } from 'lucide-react'
import { type ReactNode, type RefObject, useRef, useState } from 'react'

import { Button } from '@/renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/renderer/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/renderer/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/components/ui/select'
import { Switch } from '@/renderer/components/ui/switch'

import { DeleteDialog } from '../DeleteDialog'
import { NameDialog, NameForm, NamePopover } from '../library/NamePopover'
import type { CanvasPlace } from './canvas-commands'
import type { PropertyKind } from './component-commands'
import { FIRST_OPTION } from './component-revision'
import { Section, TextField } from './fields'
import { type InstanceActions, useInstance } from './use-components'

/** What the selected instance takes from its component, and how to change either. */
export function ComponentSection({ place }: { readonly place: CanvasPlace }) {
  const instance = useInstance(place)
  const section = useRef<HTMLDivElement>(null)
  if (!instance) return null
  const { component, properties, slots, inner } = instance
  /** For controls that go away once they are used. */
  const focus = () => section.current?.focus()
  if (!component)
    return (
      <Section title="Component" action={<Menu instance={instance} />}>
        <p className="text-muted-foreground text-xs">This component was deleted. The layer keeps its look.</p>
      </Section>
    )
  const { labels } = component
  const taken = instance.names.map(name => propertyLabel(labels, name))
  const editing = instance.outdated ? null : { instance, labels, taken }
  return (
    <div ref={section} tabIndex={-1} className="outline-none">
      <Section title="Component" action={<Menu instance={instance} />}>
        {inner ? (
          <button
            type="button"
            className="focus-visible:ring-ring flex min-w-0 items-center gap-2 rounded-sm text-left text-xs outline-none focus-visible:ring-2"
            onClick={() => {
              instance.select()
              focus()
            }}
          >
            <Name
              text={
                inner.slot === null
                  ? `Part of ${component.name}`
                  : `${propertyLabel(labels, inner.slot)} of ${component.name}`
              }
            />
          </button>
        ) : (
          <p className="flex min-w-0 items-center gap-2 text-xs">
            <Name text={component.name} />
          </p>
        )}
        {instance.outdated && (
          <Notice
            text="The component has changed."
            action="Update"
            onClick={() => {
              instance.update()
              focus()
            }}
          />
        )}
        {!instance.outdated && instance.changed && (
          <Notice
            text="Changed here only."
            action="Update component"
            onClick={() => {
              instance.push()
              focus()
            }}
          />
        )}
        {!inner &&
          properties?.map(property => (
            <Row
              key={property.name}
              name={property.name}
              labels={labels}
              editing={editing}
              onGone={focus}
              property={property}
            >
              <Property property={property} label={propertyLabel(labels, property.name)} instance={instance} />
            </Row>
          ))}
        {!inner &&
          slots.map(name => (
            <Row key={name} name={name} labels={labels} editing={editing} onGone={focus}>
              <span className="text-muted-foreground truncate">Free content</span>
            </Row>
          ))}
        {inner?.bound != null && (
          <Row name={inner.bound} labels={labels} editing={editing} onGone={focus}>
            <span className="text-muted-foreground truncate">Set by each copy</span>
          </Row>
        )}
        {properties && !instance.outdated && (
          <AddProperty key={inner?.key ?? instance.key} instance={instance} taken={taken} section={section} />
        )}
      </Section>
    </div>
  )
}

function Name({ text }: { readonly text: string }) {
  return (
    <>
      <Component aria-hidden className="text-primary size-3.5 shrink-0" />
      <span className="truncate">{text}</span>
    </>
  )
}

type Labels = DesignComponent['labels']

/** Null while the copy is outdated, because a change would start from an old revision. */
type Editing = {
  readonly instance: InstanceActions
  readonly labels: Labels
  readonly taken: readonly string[]
} | null

function Row({
  name,
  labels,
  editing,
  property,
  onGone,
  children,
}: {
  readonly name: string
  readonly labels: Labels
  readonly editing: Editing
  readonly property?: DesignComponentProperty
  readonly onGone: () => void
  readonly children: ReactNode
}) {
  const label = propertyLabel(labels, name)
  return (
    <div className="flex min-h-7 items-center gap-2 text-xs">
      <span className="text-muted-foreground w-20 shrink-0 truncate" title={label}>
        {label}
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
      {editing && <PropertyMenu name={name} property={property} onGone={onGone} {...editing} />}
    </div>
  )
}

interface Chosen {
  readonly action: 'rename' | 'delete'
  readonly option: string | null
}

function PropertyMenu({
  name,
  property,
  instance,
  labels,
  taken,
  onGone,
}: NonNullable<Editing> & {
  readonly name: string
  readonly property: DesignComponentProperty | undefined
  readonly onGone: () => void
}) {
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const label = propertyLabel(labels, name)
  const variant = property?._tag === 'variant' ? property : null
  const shown = variant && propertyLabel(labels, name, variant.value)
  const what = chosen?.option != null ? (shown ?? '') : label
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={trigger}
          render={<Button type="button" variant="ghost" size="icon-xs" aria-label={`Actions for ${label}`} />}
        >
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          {variant && (
            <>
              <DropdownMenuItem onClick={() => setChosen({ action: 'rename', option: variant.value })}>
                Rename “{shown}”
              </DropdownMenuItem>
              {variant.value !== variant.options[0] && (
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setChosen({ action: 'delete', option: variant.value })}
                >
                  Delete “{shown}”
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem onClick={() => setChosen({ action: 'rename', option: null })}>
            Rename{variant && ` “${label}”`}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => setChosen({ action: 'delete', option: null })}>
            Delete{variant && ` “${label}”`}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {chosen?.action === 'rename' && (
        <NameDialog
          title={`Rename ${what}`}
          name={what}
          taken={
            chosen.option === null || !variant
              ? taken
              : variant.options.map(option => propertyLabel(labels, name, option))
          }
          free
          onName={next => void instance.renameProperty(name, chosen.option, next)}
          onClose={() => {
            setChosen(null)
            trigger.current?.focus()
          }}
        />
      )}
      {chosen?.action === 'delete' && (
        <DeleteDialog
          title={`Delete ${what}?`}
          description={
            variant
              ? 'Copies that show it go back to the first look when you update them.'
              : 'Copies keep what they show now. They can no longer set it on their own.'
          }
          onDelete={() => {
            instance.removeProperty(name, chosen.option)
            onGone()
          }}
          onClose={() => setChosen(null)}
        />
      )}
    </>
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
      <DropdownMenuContent align="end" className="min-w-56">
        {instance.component && (
          <DropdownMenuItem disabled={!instance.changed} onClick={instance.reset}>
            Reset to the component
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={instance.detach}>Detach from the component</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Property({
  property,
  label,
  instance,
}: {
  readonly property: DesignComponentProperty
  readonly label: string
  readonly instance: InstanceActions
}) {
  const labels = instance.component?.labels ?? {}
  if (property._tag === 'text')
    return <TextField name={label} value={property.value} onChange={value => instance.set({ ...property, value })} />
  if (property._tag === 'toggle')
    return (
      <Switch
        aria-label={label}
        checked={property.value}
        onCheckedChange={value => instance.set({ ...property, value })}
      />
    )
  return (
    <>
      <Select
        value={property.value}
        onValueChange={value => {
          if (value !== null) instance.set({ ...property, value })
        }}
      >
        <SelectTrigger size="sm" aria-label={label} className="w-full min-w-0 rounded-md px-2 text-xs">
          <SelectValue>{(value: string) => propertyLabel(labels, property.name, value)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {property.options.map(option => (
            <SelectItem key={option} value={option}>
              {propertyLabel(labels, property.name, option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!instance.outdated && (
        <NamePopover
          trigger={
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Add an option to ${label}`}>
              <Plus />
            </Button>
          }
          title={`New option of ${label}`}
          placeholder="quiet"
          action="Add"
          taken={property.options.map(option => propertyLabel(labels, property.name, option))}
          free
          onName={option => instance.addOption(property, option)}
        />
      )}
    </>
  )
}

type Choice = PropertyKind | 'variant'

const CHOICES: Readonly<Record<Choice, { readonly label: string; readonly placeholder: string }>> = {
  text: { label: 'Text', placeholder: 'label' },
  toggle: { label: 'Show or hide', placeholder: 'icon' },
  slot: { label: 'Content', placeholder: 'content' },
  variant: { label: 'Variant', placeholder: 'tone' },
}

/** For the whole component a variant, for a layer in it what each instance may choose about that layer. */
function AddProperty({
  instance,
  taken,
  section,
}: {
  readonly instance: InstanceActions
  readonly taken: readonly string[]
  readonly section: RefObject<HTMLElement | null>
}) {
  const [open, setOpen] = useState(false)
  /** The button may be gone once something was added. */
  const isDone = useRef(false)
  const [kind, setKind] = useState<Choice | null>(null)
  const [variant, setVariant] = useState<string | null>(null)
  const { inner } = instance
  if (inner && (inner.bound !== null || inner.slot !== null)) return null
  const choices: readonly Choice[] = !inner ? ['variant'] : inner.text ? ['text', 'toggle'] : ['slot', 'toggle']
  const [only] = choices
  const chosen = kind ?? (choices.length === 1 ? only : null) ?? null
  const close = () => {
    setOpen(false)
    setKind(null)
    setVariant(null)
  }
  return (
    <Popover
      open={open}
      onOpenChange={next => {
        if (!next) return close()
        isDone.current = false
        setOpen(true)
      }}
    >
      <PopoverTrigger
        render={
          <Button type="button" variant="ghost" size="xs" className="text-muted-foreground -ml-2 w-fit">
            <Plus data-icon="inline-start" />
            {inner ? 'Make a property' : 'Add a variant'}
          </Button>
        }
      />
      <PopoverContent align="start" className="w-60" finalFocus={() => (isDone.current ? section.current : true)}>
        {chosen === null && (
          <p className="text-muted-foreground text-xs">Each copy of the component can then set it on its own.</p>
        )}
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
              free
              onName={name => {
                if (chosen === 'variant') setVariant(name)
                else {
                  isDone.current = true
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
              taken={[FIRST_OPTION]}
              free
              onName={option => {
                isDone.current = true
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
