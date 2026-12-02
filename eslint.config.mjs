import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';

const eslintConfig = [
  ...nextCoreWebVitals,
  {
    rules: {
      'react-hooks/set-state-in-effect': 'off',
    },
  },
  {
    // Guard client-rendered modules against accidentally importing Node/Mongo
    // server-only runtime modules (which breaks `next build --webpack` in client bundles).
    // `allowTypeImports: true` permits `import type` (erased by TypeScript at compile time).
    files: [
      'app/**/*-client.tsx',
      'app/card.tsx',
      'app/detail.tsx',
      'app/kanban.tsx',
      'app/table.tsx',
      'app/search-learning.tsx',
      'app/components/**/*.tsx',
      'app/outreach/compose-modal.tsx',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'fs',
              message: 'Node fs cannot be imported in client components.',
            },
            {
              name: 'node:fs',
              message: 'Node fs cannot be imported in client components.',
            },
            {
              name: 'mongodb',
              allowTypeImports: true,
              message: 'MongoDB driver cannot be imported as a runtime value in client components.',
            },
            {
              name: '@/lib/mongodb',
              allowTypeImports: true,
              message: 'Server DB client cannot be imported in client components.',
            },
            {
              name: '@/app/lib/brand',
              allowTypeImports: true,
              message: 'Import runtime constants from @/app/lib/brand-constants (or use import type) in client components.',
            },
            {
              name: '@/lib/research-telemetry',
              allowTypeImports: true,
              message: 'Import browser-safe helpers from @/lib/research-telemetry-shared in client components.',
            },
            {
              name: '@/lib/pipedrive-sync',
              allowTypeImports: true,
              message: 'Import browser-safe types from @/lib/pipedrive-sync-shared in client components.',
            },
          ],
        },
      ],
    },
  },
];

export default eslintConfig;
