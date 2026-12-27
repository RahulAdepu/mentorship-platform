import tailwindcssAnimate from 'tailwindcss-animate';

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    container: {
      center: true,
      padding: '2rem',
      screens: {
        '2xl': '1400px',
      },
    },
    extend: {
      colors: {
        /* Highseat palette. brand = their blue (600 = #1e71ac light brand, 400 = #67a5d9 dark brand);
           red / emerald / amber are remapped to their danger / success / warning tones. */
        brand: {
          50: '#eef5fb',
          100: '#d8ebfb',
          200: '#b9d9f4',
          300: '#92c4ee',
          400: '#67a5d9',
          500: '#3b88c3',
          600: '#1e71ac',
          700: '#045c93',
          800: '#0b4a73',
          900: '#12324a',
          950: '#1a2834',
        },
        red: {
          50: '#fdf0ee',
          100: '#fce1de',
          200: '#f5c3bf',
          300: '#edaaa4',
          400: '#d6857f',
          500: '#c4605c',
          600: '#b2403d',
          700: '#9a2929',
          800: '#7e2222',
          900: '#4d2725',
          950: '#34211f',
        },
        emerald: {
          50: '#edf7ef',
          100: '#dbeede',
          200: '#b9dcc0',
          300: '#99cda3',
          400: '#6fb07d',
          500: '#3f9457',
          600: '#218041',
          700: '#026a2e',
          800: '#035625',
          900: '#1f3a26',
          950: '#1c2b1f',
        },
        amber: {
          50: '#fcf2ea',
          100: '#f8e4d5',
          200: '#efc9a8',
          300: '#e4b389',
          400: '#cb905b',
          500: '#b8722c',
          600: '#a05602',
          700: '#844500',
          800: '#6c3900',
          900: '#4a2c14',
          950: '#312317',
        },
        surface: {
          DEFAULT: 'var(--color-surface)',
          muted: 'var(--color-surface-muted)',
          elevated: 'var(--color-surface-elevated)',
        },
        ink: {
          DEFAULT: 'var(--color-ink)',
          secondary: 'var(--color-ink-secondary)',
          muted: 'var(--color-ink-muted)',
        },

        /* ── shadcn/ui design-token colors ── */
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
        },
        chart: {
          1: 'hsl(var(--chart-1))',
          2: 'hsl(var(--chart-2))',
          3: 'hsl(var(--chart-3))',
          4: 'hsl(var(--chart-4))',
          5: 'hsl(var(--chart-5))',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(26, 24, 21, 0.05), 0 1px 3px rgba(26, 24, 21, 0.08)',
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      keyframes: {
        'page-in': {
          from: { opacity: '0', transform: 'translateY(6px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'accordion-down': {
          from: { height: '0' },
          to: { height: 'var(--radix-accordion-content-height)' },
        },
        'accordion-up': {
          from: { height: 'var(--radix-accordion-content-height)' },
          to: { height: '0' },
        },
      },
      animation: {
        'page-in': 'page-in 0.18s ease-out both',
        'accordion-down': 'accordion-down 0.2s ease-out',
        'accordion-up': 'accordion-up 0.2s ease-out',
      },
    },
  },
  plugins: [tailwindcssAnimate],
};
