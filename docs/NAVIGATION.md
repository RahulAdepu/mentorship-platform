# Navigation

How people move around the app on desktop and on phones. Code: `src/components/layout/AppShell.tsx`;
the menu items per role come from `src/app/navigation.ts`.

## Desktop (768 px and wider)

A fixed sidebar on the left lists every page the signed-in role can open, with the person's name, role,
**Sign out** and the light/dark switch at the bottom. Access requests show a count badge for founders and
co-founders when some are waiting.

## Phones (below 768 px)

- **Top bar:** app name, the light/dark switch and the menu button (☰).
- **Bottom tab bar:** the role's first four pages, always visible.
- **Menu panel:** the menu button opens a panel that slides in from the right **over** the page (it does not
  push the page down). The page behind is dimmed and does not scroll. The panel shows the person's name,
  email and role, every page for the role, and **Sign out** at the bottom.
  - It closes when you tap the **✕**, tap the dimmed area, press **Escape**, pick a page, or the page changes
    (for example with the back button).
  - Closing plays a 200 ms slide-out (taps are ignored meanwhile); with reduced motion it closes at once.
  - Accessibility: the panel is a modal dialog named "Navigation"; focus moves to its close button when it
    opens and back to the menu button when it closes.

## Tests

- `tests/unit/mobile-menu.test.tsx`: opens as a modal, locks page scroll, focus in and back, closes on ✕,
  Escape, backdrop and picking a page.
- `e2e/full/10-responsive.spec.ts`: at 390 px the panel ends flush with the right edge, nothing overflows
  sideways, and the backdrop and Escape close it.
