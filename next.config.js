// pdfkit (under @react-pdf/renderer) loads its standard fonts through its package
// `imports` map (`#standard-fonts/*` -> ./js/standard-fonts/*.cjs) with a computed
// require that output file tracing cannot follow, so the quote routes that render
// PDFs must name the folder (issue #417). Keys are route globs matched with
// `contains`, so '/api/leads/*/quotes' also covers its send and mark-signed routes;
// no brackets, which a glob reads as a character class.
const PDFKIT_STANDARD_FONTS = './node_modules/pdfkit/js/standard-fonts/**/*'

/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingIncludes: {
    '/**': ['./CHANGELOG.md'],
    '/api/leads/*/quotes': [PDFKIT_STANDARD_FONTS],
    '/api/quotes/*': [PDFKIT_STANDARD_FONTS],
  },
}

module.exports = nextConfig
