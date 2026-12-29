import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';

// Issue #417: pdfkit's standard fonts are loaded through a computed subpath import
// that output file tracing cannot follow, so every route that can render a quote
// PDF must name the font folder in next.config.js. The keys are matched the way
// next/dist/build/collect-build-traces.js matches them.
const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, '../..');
const nextConfig = require(path.join(root, 'next.config.js'));
const picomatch = require('next/dist/compiled/picomatch');
const FONTS = './node_modules/pdfkit/js/standard-fonts/**/*';

function routeFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return routeFiles(p);
    return e.name === 'route.ts' ? [p] : [];
  });
}

const pdfRoutes = routeFiles(path.join(root, 'app'))
  .filter((f) => /quotes-store|quote-pdf/.test(fs.readFileSync(f, 'utf8')))
  .map((f) => '/' + path.relative(path.join(root, 'app'), path.dirname(f)).split(path.sep).join('/'));

function includesFor(route: string): string[] {
  const includes: Record<string, string[]> = nextConfig.outputFileTracingIncludes || {};
  return Object.entries(includes)
    .filter(([key]) => picomatch(key, { dot: true, contains: true })(route))
    .flatMap(([, globs]) => globs);
}

describe('quote PDF routes carry pdfkit standard fonts', () => {
  it('finds the routes that render quote PDFs', () => {
    expect(pdfRoutes).toEqual(expect.arrayContaining([
      '/api/leads/[id]/quotes',
      '/api/leads/[id]/quotes/[quoteId]/send',
      '/api/leads/[id]/quotes/[quoteId]/mark-signed',
      '/api/quotes/[quoteId]/accept',
      '/api/quotes/[quoteId]/view',
    ]));
  });

  it.each(pdfRoutes)('%s includes the font folder', (route) => {
    expect(includesFor(route)).toContain(FONTS);
  });

  it('adds the fonts to no route outside quotes', () => {
    expect(includesFor('/api/leads')).not.toContain(FONTS);
    expect(includesFor('/api/integrations/connections')).not.toContain(FONTS);
    expect(includesFor('/quotes/[quoteId]')).not.toContain(FONTS);
  });

  it('pdfkit still loads its fonts from that folder', () => {
    const pkg = require(path.join(root, 'node_modules/pdfkit/package.json'));
    expect(pkg.imports['#standard-fonts/*'].require).toBe('./js/standard-fonts/*.cjs');
    const dir = path.join(root, 'node_modules/pdfkit/js/standard-fonts');
    expect(fs.existsSync(path.join(dir, 'Helvetica.cjs'))).toBe(true);
    expect(fs.readdirSync(path.join(dir, 'chunks')).length).toBeGreaterThan(0);
  });
});
