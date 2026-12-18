import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();

describe('Sales Lead Generator Design System v1.0 (issue 383)', () => {
  it('ships Funnel Display variable font, wave SVGs, radar logo, favicon, and provider-neutral DESIGN.md without hidden metadata', () => {
    const requiredAssets = [
      'app/fonts/FunnelDisplay.ttf',
      'public/waves-page-navy.svg',
      'public/waves-white.svg',
      'public/logo.svg',
      'app/icon.svg',
      'docs/DESIGN.md',
    ];
    for (const rel of requiredAssets) {
      expect(existsSync(join(root, rel)), rel).toBe(true);
    }

    for (const svgRel of ['public/waves-page-navy.svg', 'public/waves-white.svg', 'public/logo.svg', 'app/icon.svg']) {
      const svg = readFileSync(join(root, svgRel), 'utf8');
      expect(svg).not.toContain('c2pa:manifest');
      expect(svg.toLowerCase()).not.toContain('anthropic');
      expect(svg.toLowerCase()).not.toContain('claude');
    }

    const designDoc = readFileSync(join(root, 'docs/DESIGN.md'), 'utf8');
    expect(designDoc.toLowerCase()).not.toContain('claude code');
    expect(designDoc.toLowerCase()).not.toContain('claude.ai/artifact');
  });

  it('wires Manrope (latin + latin-ext) and local FunnelDisplay in app/layout.tsx', () => {
    const layoutSrc = readFileSync(join(root, 'app/layout.tsx'), 'utf8');
    expect(layoutSrc).toContain('Manrope');
    expect(layoutSrc).toContain('"latin-ext"');
    expect(layoutSrc).toContain('./fonts/FunnelDisplay.ttf');
    expect(layoutSrc).toContain('--font-manrope');
    expect(layoutSrc).toContain('--font-funnel');
  });

  it('defines Section 2 CSS custom properties, page-waves, heat variants, step line, focus ring, and reduced-motion rules in app/globals.css', () => {
    const css = readFileSync(join(root, 'app/globals.css'), 'utf8');
    const tokens = [
      '--color-navy:',
      '--color-navy-hover:',
      '--color-slate:',
      '--color-muted:',
      '--color-cloud:',
      '--color-surface:',
      '--color-white:',
      '--color-line:',
      '--color-border:',
      '--color-tag-grey:',
      '--color-heat-deep:',
      '--color-heat-base:',
      '--color-alpenglow:',
      '--color-peach:',
      '--color-accent:',
      '--color-accent-hover:',
      '--color-accent-tint:',
      '--font-display:',
      '--font-body:',
      '--radius-sm:',
      '--radius-md:',
      '--radius-lg:',
    ];
    for (const token of tokens) {
      expect(css).toContain(token);
    }
    expect(css).toContain('.page-waves');
    expect(css).toContain('.heat--soft');
    expect(css).toContain('.heat--band');
    expect(css).toContain('.step');
    expect(css).toContain('prefers-reduced-motion: reduce');
  });

  it('uses Heat in exactly three places on the public landing page and renders accessible button-driven FAQ items', () => {
    const pageSrc = readFileSync(join(root, 'app/page.tsx'), 'utf8');
    const heatUsages = pageSrc.match(/<Heat\s+variant=/g) ?? [];
    expect(heatUsages.length).toBe(3);
    expect(pageSrc).toContain('<Heat variant="soft">');
    expect((pageSrc.match(/<Heat\s+variant="band"/g) ?? []).length).toBe(2);
    expect(pageSrc).toContain('aria-expanded={isOpen}');
  });

  it('eliminates the GDS purple preset attribute, remaps GDS/Mantine tokens across logged-in surfaces, and renders page-waves on standalone pages (issue 387)', () => {
    const layoutSrc = readFileSync(join(root, 'app/layout.tsx'), 'utf8');
    expect(layoutSrc).not.toContain('data-gds-theme-preset');

    const css = readFileSync(join(root, 'app/globals.css'), 'utf8');
    expect(css).toContain('--gds-vibe-primary: var(--color-navy);');
    expect(css).toContain('--gds-vibe-accent: var(--color-accent);');
    expect(css).toContain('--gds-vibe-gradient: none;');
    expect(css).toContain('--gds-vibe-atmosphere: 0;');
    expect(css).toContain('.mantine-ThemeIcon-root');
    expect(css).toContain('background: transparent !important;');

    const providersSrc = readFileSync(join(root, 'app/components/Providers.tsx'), 'utf8');
    for (const slot of ['navy:', 'accent:', 'indigo:', 'blue:', 'cyan:', 'violet:', 'teal:', 'green:', 'pink:', 'grape:', 'red:', 'orange:', 'yellow:', 'gray:', 'dark:']) {
      expect(providersSrc).toContain(slot);
    }

    for (const standalonePage of [
      'app/access-pending/page.tsx',
      'app/access-denied/page.tsx',
      'app/offline/page.tsx',
      'app/privacy/page.tsx',
      'app/terms/page.tsx',
    ]) {
      const src = readFileSync(join(root, standalonePage), 'utf8');
      expect(src, standalonePage).toContain('className="page-waves"');
    }
  });
});
