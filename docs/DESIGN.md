# Sales Lead Generator design system

Version 1.0 (17 December 2026). This is the look for sales.haho.ai, made for a Next.js app on Vercel. It is written so that an AI coding assistant can apply it directly. The visual reference covers the public landing page and shared application style guide.

## Files in this folder

| File | What it is | Where it goes in the app |
|---|---|---|
| `DESIGN.md` | This document | repo root or `docs/` |
| `fonts/FunnelDisplay.ttf` | Funnel Display, variable font, weights 300 to 800 | `app/fonts/FunnelDisplay.ttf` |
| `assets/waves-page-navy.svg` | Page background waves, navy lines, 1440 × 4600 | `public/waves-page-navy.svg` |
| `assets/waves-white.svg` | White waves for the heat areas, 1200 × 520 | `public/waves-white.svg` |
| `assets/logo.svg` | Logo mark: wobbly radar rings and a pink dot | `public/logo.svg` (or inline it as a component) |
| `assets/generate-waves.py` | Python script that regenerates the page waves | keep in `scripts/`, optional |

## 1. The look in one paragraph

Calm, techy and clean. A cloud grey page with very faint concentric wobbly wave lines. Navy text and navy buttons. One warm accent: an alpenglow pink "heat" gradient over deep navy, used in exactly three places (behind the hero product preview, the privacy band, the final call to action band). Titles in Funnel Display, everything else in Manrope. Plain icons in deep pink, no tinted boxes behind them. Lots of space.

## 2. Colour tokens

Put these in `app/globals.css`. Components must use the tokens, never raw hex.

```css
:root {
  /* Neutrals */
  --color-navy: #0F1B2D;          /* text, primary buttons */
  --color-navy-hover: #1C2B44;    /* primary button hover */
  --color-slate: #4B5770;         /* body copy (6.35:1 on cloud) */
  --color-muted: #8A94A6;         /* captions, meta text only, never body copy */
  --color-cloud: #EEF0F3;         /* page background */
  --color-surface: #F6F7F9;       /* light surfaces, secondary button hover */
  --color-white: #FFFFFF;         /* cards */
  --color-line: #D9DEE5;          /* dividers, header border */
  --color-border: #C3CAD4;        /* button and input borders */
  --color-tag-grey: #E6E9EE;      /* "New" tags, white button hover */

  /* Heat (only inside the heat recipe, see section 6) */
  --color-heat-deep: #1B2A4A;     /* heat base, wave line colour */
  --color-heat-base: #2E4370;     /* glow fill */
  --color-alpenglow: #F57E6F;     /* heat gradient, logo dot, step line end */
  --color-peach: #FFC2B5;         /* tiny highlight in the glow, never behind text */

  /* Pink for text, links, labels, icons */
  --color-accent: #B8394F;        /* deep alpenglow, 4.92:1 on cloud */
  --color-accent-hover: #962E41;
  --color-accent-tint: #FCE6EA;   /* "Hot" tag background */

  /* Fonts (set by next/font, see section 4) */
  --font-display: var(--font-funnel), system-ui, sans-serif;
  --font-body: var(--font-manrope), system-ui, sans-serif;

  /* Shape and layout */
  --radius-sm: 6px;               /* tags */
  --radius-md: 10px;              /* buttons, inputs */
  --radius-lg: 16px;              /* cards */
  --container: 1200px;
  --gutter: 24px;
  --section-gap: 112px;
}
```

Never use `#F57E6F` for text: it fails contrast on light backgrounds. Use `--color-accent` for any pink text or icon.

## 3. Tailwind

### Tailwind v4 (`app/globals.css`, after `@import "tailwindcss";`)

```css
@theme inline {
  --color-navy: var(--color-navy);
  --color-navy-hover: var(--color-navy-hover);
  --color-slate: var(--color-slate);
  --color-muted: var(--color-muted);
  --color-cloud: var(--color-cloud);
  --color-surface: var(--color-surface);
  --color-line: var(--color-line);
  --color-border: var(--color-border);
  --color-tag-grey: var(--color-tag-grey);
  --color-heat-deep: var(--color-heat-deep);
  --color-heat-base: var(--color-heat-base);
  --color-alpenglow: var(--color-alpenglow);
  --color-peach: var(--color-peach);
  --color-accent: var(--color-accent);
  --color-accent-hover: var(--color-accent-hover);
  --color-accent-tint: var(--color-accent-tint);
  --font-display: var(--font-funnel), system-ui, sans-serif;
  --font-sans: var(--font-manrope), system-ui, sans-serif;
  --radius-sm: 6px;
  --radius-md: 10px;
  --radius-lg: 16px;
}
```

### Tailwind v3 (`tailwind.config.ts`)

```ts
theme: {
  extend: {
    colors: {
      navy: { DEFAULT: "var(--color-navy)", hover: "var(--color-navy-hover)" },
      slate: "var(--color-slate)",          // note: replaces Tailwind's slate scale
      muted: "var(--color-muted)",
      cloud: "var(--color-cloud)",
      surface: "var(--color-surface)",
      line: "var(--color-line)",
      border: "var(--color-border)",
      "tag-grey": "var(--color-tag-grey)",
      heat: { deep: "var(--color-heat-deep)", base: "var(--color-heat-base)" },
      alpenglow: "var(--color-alpenglow)",
      peach: "var(--color-peach)",
      accent: { DEFAULT: "var(--color-accent)", hover: "var(--color-accent-hover)", tint: "var(--color-accent-tint)" },
    },
    fontFamily: {
      display: ["var(--font-funnel)", "system-ui", "sans-serif"],
      sans: ["var(--font-manrope)", "system-ui", "sans-serif"],
    },
    borderRadius: { sm: "6px", md: "10px", lg: "16px" },
    maxWidth: { container: "1200px" },
  },
},
```

If the app uses shadcn/ui, map its variables too: `--background` to cloud, `--foreground` to navy, `--primary` to navy, `--primary-foreground` to white, `--muted-foreground` to slate, `--border` to line, `--ring` to accent, `--radius` to 10px.

## 4. Fonts with next/font

Copy `fonts/FunnelDisplay.ttf` to `app/fonts/FunnelDisplay.ttf`. Then in `app/layout.tsx`:

```tsx
import { Manrope } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";

const manrope = Manrope({
  subsets: ["latin", "latin-ext"],          // latin-ext covers Hungarian accents
  weight: ["400", "500", "600", "700"],
  variable: "--font-manrope",
  display: "swap",
});

const funnel = localFont({
  src: "./fonts/FunnelDisplay.ttf",
  weight: "300 800",                        // variable font range
  variable: "--font-funnel",
  display: "swap",
});

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${manrope.variable} ${funnel.variable}`}>
      <body className="bg-cloud text-navy font-sans antialiased">{children}</body>
    </html>
  );
}
```

Optional: convert the .ttf to .woff2 (for example `npx ttf2woff2 < FunnelDisplay.ttf > FunnelDisplay.woff2`) and point `src` at the .woff2 to make it smaller.

## 5. Typography scale

| Role | Font | Size | Weight | Line height | Letter spacing | Colour |
|---|---|---|---|---|---|---|
| H1 (hero) | Funnel Display | `clamp(40px, 4.4vw, 58px)` | 600 | 1.05 | -0.035em | navy |
| H2 (section) | Funnel Display | 42px (32px on mobile) | 600 | 1.12 | -0.03em | navy (white on heat) |
| H2 (CTA band) | Funnel Display | 38px | 600 | 1.12 | -0.03em | white |
| Stat number | Funnel Display | 40px | 600 | 1 | -0.03em | navy |
| H3 (card) | Funnel Display | 19px | 600 | 1.3 | -0.01em | navy |
| Section label | Manrope | 12px, uppercase | 700 | 1.4 | 0.1em | accent |
| Body large | Manrope | 18px | 400 | 1.6 | 0 | slate |
| Body | Manrope | 16px | 400 | 1.6 | 0 | slate |
| Small / meta | Manrope | 14px | 500 | 1.5 | 0 | slate (muted only for meta) |
| Button | Manrope | 15px | 600 | 1 | 0 | per button |

Add `text-wrap: balance` to headings. Body text never smaller than 16px; nothing smaller than 12px.

## 6. Recipes

### 6.1 Page waves (faint background lines)

Copy `assets/waves-page-navy.svg` to `public/`. Put one wave layer inside the page wrapper, which must be `position: relative`.

```css
.page-waves {
  position: absolute;
  inset: 0;
  z-index: 5;                 /* above sections so the lines run through the heat bands */
  pointer-events: none;
  background: url("/waves-page-navy.svg") top center / 1440px auto no-repeat;
  mix-blend-mode: multiply;
  opacity: 0.55;
}
```

```tsx
<div className="relative min-h-screen bg-cloud">
  <div className="page-waves" aria-hidden="true" />
  {/* header, sections, footer */}
</div>
```

The SVG is about 400 KB. Load it as a CSS background (never inline it in JSX). For the logged-in app screens, use the waves only on empty states and the login page, not behind data tables. To change the ring positions, edit `centers` in `generate-waves.py` and run `python3 generate-waves.py` (it writes to `assets/waves-page-navy.svg`).

### 6.2 Heat glow (the alpenglow element)

Shared CSS. Each heat area contains three empty decorative divs before its content.

```css
.heat { position: relative; isolation: isolate; }
.heat > * { position: relative; z-index: 1; }

.heat > .heat-glow,
.heat > .heat-shade,
.heat > .heat-lines { position: absolute; z-index: 0; pointer-events: none; }

.heat > .heat-glow {
  background:
    radial-gradient(14% 26% at 50% 40%, rgba(255,194,181,.7) 0%, rgba(255,194,181,0) 70%),
    radial-gradient(66% 82% at 30% 55%, #F57E6F 0%, rgba(245,126,111,0) 80%),
    radial-gradient(56% 76% at 74% 42%, #F57E6F 0%, rgba(245,126,111,0) 78%),
    radial-gradient(26% 40% at 96% 92%, #1B2A4A 0%, rgba(27,42,74,0) 72%),
    radial-gradient(24% 36% at 2% 6%, #1B2A4A 0%, rgba(27,42,74,0) 72%),
    #2E4370;
}
.heat > .heat-shade { background: rgba(15, 27, 45, 0.30); }   /* keeps white text at about 4.5:1 */
.heat > .heat-lines {
  inset: 0;
  background: url("/waves-white.svg") center / cover no-repeat;
}

/* Variant A: soft hero glow. No box, feathered edges, sits behind the product preview. */
.heat--soft { background: transparent; overflow: visible; padding: 72px 64px; }
.heat--soft > .heat-glow  { inset: -2% -4%; filter: blur(56px); }
.heat--soft > .heat-shade { inset: 6% 4%; filter: blur(40px); opacity: .15; }
.heat--soft > .heat-lines { mask-image: radial-gradient(closest-side, #000 55%, transparent); }

/* Variant B: solid full-width band with clear straight edges (privacy band, final CTA). */
.heat--band { background: #1B2A4A; overflow: hidden; color: #fff; }
.heat--band > .heat-glow  { inset: -14% -6%; filter: blur(40px); }
.heat--band > .heat-shade { inset: 0; }
```

```tsx
export function Heat({ variant, className = "", children }:
  { variant: "soft" | "band"; className?: string; children: React.ReactNode }) {
  return (
    <div className={`heat heat--${variant} ${className}`}>
      <div className="heat-glow" aria-hidden="true" />
      <div className="heat-shade" aria-hidden="true" />
      <div className="heat-lines" aria-hidden="true" />
      {children}
    </div>
  );
}
```

Band padding: privacy band `104px 24px`, CTA band `96px 24px`, both with `margin-top: 112px`. Text on a band: headings white, body `rgba(255,255,255,.88)`, dividers `rgba(255,255,255,.28)`.

Use the heat in **these three places only**: hero product preview (soft), "Your inbox stays yours" privacy band (band), final "Book a demo" band (band). Inside the logged-in app, use it at most once per screen, for example a welcome or empty state, never on tables, forms or navigation.

### 6.3 Steps line (navy to pink)

```css
.step { border-top: 3px solid #1B2A4A; border-image: linear-gradient(90deg, #1B2A4A, #F57E6F 70%, #FFC2B5) 1; padding-top: 24px; }
```

### 6.4 Logo

`assets/logo.svg`: three wobbly concentric rings in navy (stroke 1.6) and a pink `#F57E6F` dot, meaning "a lead found". Show it at 32px next to "Sales Lead Generator" in Funnel Display 600, 18px. Use it as the favicon too (`app/icon.svg`). On navy, switch the ring strokes to white and keep the pink dot.

## 7. Components

**Buttons** (48px tall, `--radius-md`, padding 0 22px, Manrope 600 15px, transition 150ms on colour, background and border):

| Variant | Rest | Hover | Use |
|---|---|---|---|
| Primary | bg navy, text white | bg navy-hover | "Book a demo", main action, one per view |
| Secondary | bg white, 1px border, text navy | border navy, bg surface | "Log in", "See how it works" |
| White (on heat) | bg white, text navy | bg tag-grey | the CTA inside a heat band |

Focus for every interactive element: `outline: 2px solid var(--color-accent); outline-offset: 3px`. Never remove it.

**Header:** sticky, `background: rgba(238,240,243,.9)`, `backdrop-filter: blur(8px)`, bottom border line. Logo left; nav "Product, How it works, Pricing, FAQ" in Manrope 500 15px slate (hover navy); "Log in" secondary and "Book a demo" primary on the right. Mobile: collapse the nav into a menu button with a visible label.

**Cards:** white, 1px border line, `--radius-lg`, padding 28px, no shadow or a very light one (`0 1px 2px rgba(15,27,45,.04)`). Icon on top: plain 28px stroke icon (Lucide works, stroke 1.75) in accent colour, no tile or circle behind it. Then H3, then body in slate.

**Section label + heading:** small uppercase accent label above every H2 (for example "HOW IT WORKS"), 12px gap, then the H2.

**Tags:** `--radius-sm`, 12px Manrope 600, padding 3px 8px. Hot: accent-tint bg with accent text. Signed: navy bg with white text. New: tag-grey bg with slate text. Always include the word; never rely on colour alone.

**Pricing cards:** three white cards. The recommended plan gets a 2px navy border and a small "Most popular" tag (radius 6px, navy bg, white text). Prices are placeholders until Csaba confirms them.

**FAQ:** accordion with real `<button aria-expanded>` questions, Funnel Display 600 18px, hover accent; answers in slate body text. Every question must have an answer.

**Pipeline board (product preview and app Kanban):** white columns on surface, column titles in Manrope 700 12px uppercase slate, deal cards white with 1px line border and radius 10px, org name in navy 600, value in slate, tag at the bottom.

**Footer:** line border on top, "© 2026 Moldován Csaba Kft. · Budapest" in slate 14px, links Privacy, Terms, What's new, Contact in slate (hover accent).

## 8. Layout

Max width 1200px, 24px side padding, 112px between sections (72px on mobile). Grid: hero 2 columns (text 5/12, preview 7/12), stacking on mobile under 960px. Feature cards 3 columns, 2 on tablet, 1 on mobile. Stats row 3 columns. Mobile first; no horizontal scroll at 360px.

## 9. Accessibility checklist

- Body text slate on cloud is 6.35:1; pink text uses `--color-accent` (4.92:1). Never pink `#F57E6F` or peach for text.
- White text on heat needs the 30% navy shade layer. Keep peach away from text.
- Buttons and tap targets at least 44 × 44px.
- All decorative layers (`page-waves`, `heat-*`, icons beside text) have `aria-hidden="true"`.
- Respect reduced motion: `@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }`.
- Hungarian text: load `latin-ext` for Manrope; check Funnel Display renders ő and ű at title sizes.

## 10. Do and don't (decided by David)

Do:
- Keep it simple: cloud grey, navy, one pink accent.
- Use the heat glow only in the three places above, with a light navy shade under any text.
- Let the wave lines run across the whole page and through the heat areas.
- Use plain stroke icons in deep pink, straight on the card.

Don't:
- No italic "accent" words inside headings.
- No pill badges with a little status dot ("● New feature").
- No tinted squares or circles behind icons.
- No dark boxes around the glows.
- No blue, violet, green or yellow accents. No ember or brick red (`#B23A2C`, `#B4532A`). No espresso browns.
- No Instrument Serif and no Sora; titles are Funnel Display only.
- No gradients on buttons or text.

## 11. Copy and UX rules

- One call to action wording everywhere: **"Book a demo"**.
- Speak to sports organisations (clubs, federations, sponsors). Plain words, no jargon such as "BANT", "MEDDPICC" or "CPQ" on public pages; keep those inside the app.
- Every FAQ question has an answer.
- Placeholders Csaba must fill before going live: prices `[€ —]`, the business contact email `[YOUR BUSINESS EMAIL]` (replace the personal Gmail in the legal pages too), the placeholder organisation names in the pipeline preview, and a check that the FAQ answers are accurate.

## 12. Implementation checklist

Checklist for applying the design system to the Next.js application:

```
Apply the design system in design-system/DESIGN.md to this Next.js app. Work on a new branch and keep all behaviour and data logic unchanged; this is a visual change only.

1. Read design-system/DESIGN.md fully. Detect whether the app uses Tailwind v3 or v4 and whether it uses shadcn/ui.
2. Copy design-system/fonts/FunnelDisplay.ttf to app/fonts/ and set up Manrope and Funnel Display with next/font as in section 4.
3. Add the colour tokens from section 2 to app/globals.css and the matching Tailwind config from section 3. If shadcn/ui is used, map its variables as described.
4. Copy waves-page-navy.svg and waves-white.svg to public/ and logo.svg to app/icon.svg. Add the page-waves layer and the Heat component from section 6.
5. Restyle the public landing page (/) to match the design canvas and sections 5 to 8: header, hero with the soft heat preview, stats, how it works steps, product cards, privacy heat band, pricing, FAQ with answers, final Book a demo heat band, footer.
6. Restyle shared UI (buttons, cards, inputs, tags, nav, Kanban board) inside the logged-in app with the same tokens. Do not add heat glows to tables or forms.
7. Replace every hard-coded colour and font in components with the tokens. Search for hex values and old font names and report any left over.
8. Follow the do and don't list in section 10 and the copy rules in section 11. Leave the placeholders as they are and list them for me.
9. Run the build and lint, fix errors, then show me screenshots of / at 1440px and 390px wide and summarise what changed.
```

On Vercel, push the branch and open the preview deployment to review it before merging to production.
