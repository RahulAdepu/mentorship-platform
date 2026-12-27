# Theme and colours

The app uses the colour palette of highseat.com: warm stone neutrals with a soft blue brand. Dark is the
default; the sun/moon button switches to light and the choice is remembered on the device.

Where the colours live:

- `src/styles/index.css`: page, card, text and border colours (`--color-*`) and the shadcn tokens
  (`--primary`, `--destructive`, `--ring`, …) for light (`:root`) and dark (`.dark`).
- `tailwind.config.js`: the `brand` scale (Highseat blue) and the `red`, `emerald` and `amber` scales,
  remapped to Highseat's danger, success and warning tones, so existing classes pick them up.
- `src/lib/theme.ts`: switching themes also updates the browser bar colour (`theme-color`).

| Role                                | Light                                                     | Dark                     |
| ----------------------------------- | --------------------------------------------------------- | ------------------------ |
| Page background                     | `#fbfaf9`                                                 | `#11100f`                |
| Cards and panels                    | `#ffffff`                                                 | `#181715`                |
| Subtle fill / hover                 | `#f6f5f3`                                                 | `#1f1e1c`                |
| Border                              | `#dddad6`                                                 | `#3a3834`                |
| Main text                           | `#1a1815`                                                 | `#efeeec`                |
| Secondary text                      | `#423f3b`                                                 | `#cccac7`                |
| Muted text                          | `#6c6863`                                                 | `#9b9893`                |
| Brand (buttons, links, active menu) | `#1e71ac`                                                 | `#67a5d9`                |
| Focus ring                          | `#0077ec`                                                 | `#59a6ff`                |
| Success                             | `#218041`                                                 | `#6fb07d`                |
| Warning                             | `#a05602`                                                 | `#cb905b`                |
| Danger                              | `#b2403d`                                                 | `#d6857f`                |
| Charts                              | brand, teal `#027c7d`, violet `#695ead`, warning, success | lighter versions of each |

Every text/background pair used for buttons, badges and body text meets WCAG AA (4.5:1 or better); for
example white on the brand blue is 5.0:1 and dark text on the dark-mode blue is 7.2:1.

Fonts stay Inter (Highseat also uses Overused Grotesk for headings; not added, to avoid an extra download).

Layout, type scale, radii and button hierarchy are described in [DESIGN.md](DESIGN.md).
