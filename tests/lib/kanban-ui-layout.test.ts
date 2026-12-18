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

  it('uses an unconstrained native horizontal Kanban scroller, clip-only main/body overflow, and hybrid fine-pointer wheel support (issue 381)', () => {
    const kanbanSrc = fs.readFileSync(path.resolve(process.cwd(), 'app/kanban.tsx'), 'utf8');
    const appLayoutSrc = fs.readFileSync(path.resolve(process.cwd(), 'app/components/AppLayout.tsx'), 'utf8');
    const globalsCss = fs
      .readFileSync(path.resolve(process.cwd(), 'app/globals.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');

    // Native horizontal scroller replaces Mantine ScrollArea so inline overflowY: 'hidden'
    // and ScrollAreaRoot overflow: hidden never trap vertical page scrolling.
    expect(kanbanSrc).not.toContain('<ScrollArea');
    expect(kanbanSrc).toContain('className="kanban-scroll-viewport"');
    expect(kanbanSrc).toContain("'(pointer: fine), (any-pointer: fine)'");

    // AppLayout <main> must use overflowX: 'clip' rather than 'auto' so computed
    // overflowY remains 'visible' and window/document remains the single vertical scroller.
    expect(appLayoutSrc).toContain("overflowX: 'clip'");
    expect(appLayoutSrc).not.toContain("overflowX: 'auto'");

    // html stays at default overflow: visible; body owns overflow-x: clip
    expect(globalsCss).not.toMatch(/html\s*,\s*body\s*\{[\s\S]*?overflow-x\s*:\s*clip/);
    expect(globalsCss).toMatch(/body\s*\{[^}]*overflow-x\s*:\s*clip/);

    // [data-gds-kanban-column-body] must never force min-height: 0, which caused
    // column Paper containers to freeze at viewport height while cards spilled out below.
    const bodyRuleMatch = globalsCss.match(
      /\[data-gds-kanban-column\]\s+\[data-gds-kanban-column-body\]\s*\{([^}]*)\}/
    );
    expect(bodyRuleMatch).not.toBeNull();
    expect(bodyRuleMatch![1]).not.toMatch(/min-height\s*:\s*0\b/);
    expect(bodyRuleMatch![1]).toMatch(/height\s*:\s*auto\b/);

    // Kanban horizontal viewport grows vertically with unconstrained height
    const viewportRuleMatch = globalsCss.match(
      /\[data-tour="kanban-board"\]\s+\.kanban-scroll-viewport\s*\{([^}]*)\}/
    );
    expect(viewportRuleMatch).not.toBeNull();
    expect(viewportRuleMatch![1]).toMatch(/height\s*:\s*auto\b/);
    expect(viewportRuleMatch![1]).toMatch(/overflow-x\s*:\s*auto\b/);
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
