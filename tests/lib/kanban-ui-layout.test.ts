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

  it('implements industry-standard fixed-viewport board track with independent per-column vertical scroll and overflow-contained column frames (issue 384)', () => {
    const kanbanSrc = fs.readFileSync(path.resolve(process.cwd(), 'app/kanban.tsx'), 'utf8');
    const salesPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'app/sales/[brand]/sales-page-client.tsx'),
      'utf8',
    );
    const globalsCss = fs
      .readFileSync(path.resolve(process.cwd(), 'app/globals.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');

    // Viewport-bounded pipeline board shell on SalesPageClient (kanban view only)
    expect(salesPageSrc).toContain("const isKanbanViewportLocked = view === 'kanban'");
    expect(salesPageSrc).toContain("flex: isKanbanViewportLocked ? '0 0 auto' : 1");
    expect(salesPageSrc).toContain("height: 'calc(100dvh - 48px)'");

    // Absolute inset-0 track inside relative flex-1 root guarantees definite 100% column height
    expect(globalsCss).toMatch(/\.kanban-board-root\s*\{[^}]*position\s*:\s*relative/);
    expect(globalsCss).toMatch(/\.kanban-board-track\s*\{[^}]*position\s*:\s*absolute/);
    expect(globalsCss).toMatch(/\.kanban-board-track\s*\{[^}]*inset\s*:\s*0/);

    // Self-owned StandardKanbanColumn + StandardKanbanCard + SmartMouseSensor/SmartTouchSensor + autoScroll
    expect(kanbanSrc).toContain('function StandardKanbanColumn(');
    expect(kanbanSrc).toContain('function StandardKanbanCard(');
    expect(kanbanSrc).toContain('class SmartMouseSensor extends MouseSensor');
    expect(kanbanSrc).toContain('class SmartTouchSensor extends TouchSensor');
    expect(kanbanSrc).toContain('autoScroll');
    expect(kanbanSrc).not.toContain('window.scrollBy(');

    // Column frame inside column-direction shell MUST use flex: 1 1 0% (NEVER flex: 0 0 320px,
    // which set a 320px vertical flex-basis and froze the rounded column box after 1.5 cards).
    const colRuleMatch = globalsCss.match(
      /\[data-gds-kanban-column\]:not\(\[data-gds-kanban-column="BACKLOG"\]\):not\(\[data-gds-kanban-column-collapsed="true"\]\)\s*\{([^}]*)\}/,
    );
    expect(colRuleMatch).not.toBeNull();
    expect(colRuleMatch![1]).not.toMatch(/flex\s*:\s*0\s+0\s+320px/);
    expect(colRuleMatch![1]).toMatch(/flex\s*:\s*1\s+1\s+0%/);
    expect(colRuleMatch![1]).toMatch(/overflow\s*:\s*hidden\s*!important/);

    // Column scroll body MUST enforce min-height: 0 and overflow-y: auto so each column scrolls independently
    const bodyRuleMatch = globalsCss.match(
      /\.kanban-column-scroll-body,\s*\[data-gds-kanban-column\]\s+\[data-gds-kanban-column-body\]\s*\{([^}]*)\}/,
    );
    expect(bodyRuleMatch).not.toBeNull();
    expect(bodyRuleMatch![1]).toMatch(/min-height\s*:\s*0\s*!important/);
    expect(bodyRuleMatch![1]).toMatch(/overflow-y\s*:\s*auto\s*!important/);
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
