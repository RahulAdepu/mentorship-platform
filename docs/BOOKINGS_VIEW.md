# Bookings view: date groups

The admin Bookings page (`src/features/admin/BookingsPage.tsx`) groups dated lists by calendar day. Each day is a collapsible group so a long list can be folded down to the date you care about.

## What is grouped

| List                        | Grouped by                                           | Group order                               |
| --------------------------- | ---------------------------------------------------- | ----------------------------------------- |
| Bookings tab (every filter) | The slot's calendar day in the displayed zone        | Ascending for Upcoming, else newest first |
| Waiting list tab            | The target Saturday (`targetDateIst`, an India date) | Soonest first                             |
| Switch requests tab         | Not grouped (no date of its own)                     | -                                         |

Rows inside a group keep their existing order (by time). The displayed zone comes from `useDisplayZone()`, so "Show IST" regroups the list; the day label uses `groupByDay` in `src/lib/datetime.ts` ("Sat, Jan 2").

## The group header

A real `<button>` inside an `<h2>`: date label, a count ("3 bookings"), and a chevron on the right that rotates when open. It has `aria-expanded` and `aria-controls` (the panel's id), and is at least 44px tall. The closed panel stays in the DOM so it can animate, but is `inert` and `invisible`.

Open and close is a gentle 200ms height and fade transition (CSS grid rows, no library). The global `prefers-reduced-motion` rule removes it. See `docs/ANIMATIONS.md`.

## Default open or closed

Implemented in `src/lib/dateGroups.ts` (`defaultOpenKeys`):

- Groups before today (in the displayed zone) start collapsed.
- With 3 or fewer current/future groups, all of them start open.
- With more than 3, only the nearest one starts open.

State is local to the page: nothing is saved, and changing the Show filter resets it.

## Reuse

`src/components/ui/CollapsibleGroup.tsx` is generic: give it a `title`, optional `countLabel`, `defaultOpen`, and children. Use it for any dated or categorised list that can get long.
