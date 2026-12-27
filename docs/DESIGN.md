# Design principles

The interface aims for the calm of Apple and Nike web pages: lots of space, strong type, little decoration.
Colours are fixed by the Highseat palette (see [THEME.md](THEME.md)); this page covers everything else.
Motion is covered in [ANIMATIONS.md](ANIMATIONS.md).

## Principles

1. **Space over boxes.** One level of card at most. Inside a card use spacing and hairline dividers, not
   more bordered boxes. Stat tiles and highlights use a soft fill (`bg-surface-muted`) with no border.
2. **Type carries the hierarchy.** Big, semibold page titles with tight tracking; quiet secondary text.
3. **Neutral first.** Brand blue is only for the primary action, links and the active state. Status colours
   (green, amber, red) appear in small badges and alerts, never as large backgrounds.
4. **One loud action per area.** A single filled pill is the primary action; the rest are subtle or ghost.
   Nothing is removed, the less important actions are just quieter.
5. **Accessible always.** AA contrast, 44px touch targets on navigation and form controls, visible focus,
   every control labelled.

## Type scale

| Use                    | Classes                                             |
| ---------------------- | --------------------------------------------------- |
| Page title (`h1`)      | `text-3xl font-semibold tracking-tight md:text-4xl` |
| Page intro             | `text-base text-ink-muted`                          |
| Card / section title   | `text-lg font-semibold tracking-tight`              |
| Dialog title           | `text-xl font-semibold tracking-tight`              |
| Body                   | `text-sm`                                           |
| Captions, hints, notes | `text-xs text-ink-muted`                            |
| Stat number            | `text-4xl font-semibold tracking-tight`             |

Inter stays the only font. `src/styles/index.css` turns on its calmer single-storey "a" and stylistic set
(`font-feature-settings: 'cv11', 'ss03'`), applies a slightly tighter letter-spacing and font smoothing, and
balances heading line breaks. No extra font file is downloaded.

## Spacing and radii

- Page sections are `space-y-8` apart; the main column has `pt-8` / `pb-12` on desktop.
- Cards have `p-6`; stat tiles `p-5`. Inputs and selects are `h-11` with `px-4`.
- Radii: cards, dialogs, alerts and stat tiles `rounded-2xl`; inputs, selects, menus `rounded-xl`;
  buttons, badges, filter chips and nav items `rounded-full`.
- Shadows are only used for floating things (dialogs, menus, toasts).

## Buttons

| Variant       | Look                         | Use                                                                              |
| ------------- | ---------------------------- | -------------------------------------------------------------------------------- |
| `primary`     | filled brand pill            | the one main action in an area                                                   |
| `secondary`   | subtle filled pill           | supporting actions                                                               |
| `outline`     | hairline pill                | alternatives in forms                                                            |
| `ghost`       | text, fill on hover          | tertiary actions (Refresh, Clear, Sign out)                                      |
| `quietDanger` | red text, faint red on hover | risky actions that open a confirmation (Suspend, Cancel booking, Close bookings) |
| `danger`      | filled red pill              | only the confirming action inside a confirmation dialog                          |

## Navigation and layout

- Desktop sidebar: same colour as the page, a hairline on its right edge, rounded-full nav items; the active
  item has a soft neutral fill.
- Phone: translucent top bar and bottom bar with hairline borders; the active tab is full-strength text.
  The phone menu panel and its slide-in/out are unchanged.
- The "Times in ..." zone bar has no border or background; it sits quietly above the page title.
- Empty states are centred on a soft card with no dashed border; loading states are a centred spinner.

## Where things live

- Tokens and base type: `src/styles/index.css`, `tailwind.config.js`.
- Shared components: `src/components/ui/` (Button, Card, Badge, Input, Select, Textarea, Tabs, Alert, Modal,
  Toast, Stat, EmptyState), `src/components/layout/` (AppShell, ZoneBar, SiteFooter),
  `src/components/feedback/States.tsx`, `src/features/shared/PageHeader.tsx`.
- Pages follow these through the shared components; page files only add layout classes.
