import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Kanban UI layout, light color-scheme lock, and EUR forecast currency (issue 376)', () => {
  it('enforces light color scheme across RootLayout and MantineProvider so GDS light canvas and Mantine surfaces never split into mixed dark/light rendering', () => {
    const layoutSrc = fs.readFileSync(path.resolve(process.cwd(), 'app/layout.tsx'), 'utf8');
    const providersSrc = fs.readFileSync(path.resolve(process.cwd(), 'app/components/Providers.tsx'), 'utf8');

    expect(layoutSrc).toContain('data-gds-theme-preset="default"');
    expect(layoutSrc).toContain('data-mantine-color-scheme="light"');
    expect(providersSrc).toContain('forceColorScheme="light"');
  });

  it('restricts Kanban ScrollArea to horizontal scrolling and lets column containers grow vertically around all cards', () => {
    const kanbanSrc = fs.readFileSync(path.resolve(process.cwd(), 'app/kanban.tsx'), 'utf8');
    const globalsCss = fs
      .readFileSync(path.resolve(process.cwd(), 'app/globals.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');

    expect(kanbanSrc).toContain('<ScrollArea scrollbars="x"');

    // [data-gds-kanban-column-body] must never force min-height: 0, which caused
    // column Paper containers to freeze at viewport height while cards spilled out below.
    const bodyRuleMatch = globalsCss.match(
      /\[data-gds-kanban-column\]\s+\[data-gds-kanban-column-body\]\s*\{([^}]*)\}/
    );
    expect(bodyRuleMatch).not.toBeNull();
    expect(bodyRuleMatch![1]).not.toMatch(/min-height\s*:\s*0\b/);
    expect(bodyRuleMatch![1]).toMatch(/height\s*:\s*auto\b/);

    // ScrollArea viewport inside [data-tour="kanban-board"] must allow vertical growth
    expect(globalsCss).toMatch(/\.m_c0783ff9[\s\S]*?height\s*:\s*auto\s*!important/);
    expect(globalsCss).toMatch(/\.m_c0783ff9[\s\S]*?overflow-y\s*:\s*visible\s*!important/);
  });

  it('includes currency in computeDealSizeBandForecast and falls back to workspace currency in SalesPageClient', () => {
    const forecastSrc = fs.readFileSync(path.resolve(process.cwd(), 'app/lib/forecast.ts'), 'utf8');
    const salesPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'app/sales/[brand]/sales-page-client.tsx'),
      'utf8'
    );

    expect(forecastSrc).toMatch(/return\s*\{\s*currency,\s*pipeline,/);
    expect(salesPageSrc).toContain("(boardMeta.forecast.currency || currency) === 'EUR'");
    expect(salesPageSrc).toContain("(boardMeta?.forecast?.currency || currency) === 'EUR'");
  });
});
