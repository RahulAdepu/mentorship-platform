# Animations

Small, gentle motion, only where it helps. CSS only (Tailwind transitions, `tailwindcss-animate`, one keyframe); no animation library.

| What                                         | Where                                                                                                | Motion                                                                                                                                    |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Page content on route change                 | `main` in `src/components/layout/AppShell.tsx` (`animate-page-in`, keyframe in `tailwind.config.js`) | fade + 6px slide up, 180ms ease-out                                                                                                       |
| Buttons                                      | `src/components/ui/Button.tsx`                                                                       | colour/shadow 150ms ease-out; `active:scale-[0.98]` press                                                                                 |
| Dialogs                                      | `src/components/ui/Modal.tsx`                                                                        | fade + zoom 95%, 200ms (overlay fades 200ms)                                                                                              |
| Select menu                                  | `src/components/ui/Select.tsx`                                                                       | fade + zoom + 2px slide, 150ms                                                                                                            |
| Toast                                        | `src/components/ui/Toast.tsx`                                                                        | fade + slide up 8px, 200ms                                                                                                                |
| Alerts                                       | `src/components/ui/Alert.tsx`                                                                        | fade in, 200ms                                                                                                                            |
| Nav links (sidebar, mobile menu, bottom bar) | `AppShell.tsx`                                                                                       | colour 150ms                                                                                                                              |
| Mobile menu panel                            | `AppShell.tsx`                                                                                       | slides in from the right (ease-out) and back out on close (ease-in), backdrop fades, 200ms each way; closes instantly with reduced motion |
| Toggle switches                              | `ZoneBar.tsx`, `SettingsPage.tsx`                                                                    | thumb translate and track colour (already smooth)                                                                                         |

Cards and table rows are deliberately not animated.

## Reduced motion

`src/styles/index.css` has a `prefers-reduced-motion: reduce` block that cuts every animation and transition to ~0ms. Both Playwright configs set `reducedMotion: 'reduce'`, so end-to-end tests and screenshots are deterministic.

Animations only move on the Y axis (or fade/zoom), so they cannot cause horizontal overflow.
