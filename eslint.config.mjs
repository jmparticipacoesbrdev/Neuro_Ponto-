import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlatCompat } from '@eslint/eslintrc';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  {
    ignores: [
      '.next/**',
      '.agents/**',
      'mobile/**',
      'node_modules/**',
      'out/**',
      'playwright-report/**',
      'test-results/**',
      'next-env.d.ts',
      'supabase/.temp/**',
      'src/infrastructure/supabase/database.types.ts',
    ],
  },
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    files: ['src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'next',
              message: 'src/domain deve permanecer 100% puro, sem imports de Next.js.',
            },
            {
              name: 'react',
              message: 'src/domain deve permanecer 100% puro, sem imports de React.',
            },
          ],
          patterns: [
            {
              group: ['next/*', 'react-*', '@supabase/*'],
              message: 'src/domain deve permanecer 100% puro, sem dependencias de framework ou Supabase.',
            },
            {
              group: [
                '../infrastructure/*',
                '../../infrastructure/*',
                '../../../infrastructure/*',
                '@/infrastructure/*',
                '../app/*',
                '../../app/*',
                '../../../app/*',
                '@/app/*',
              ],
              message: 'src/domain nao pode importar de infrastructure ou app.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/app/**/*-client.tsx', 'src/components/client/**/*.ts', 'src/components/client/**/*.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@/domain/*',
                '../domain/*',
                '../../domain/*',
                '../../../domain/*',
                '../../../../domain/*',
                '@/infrastructure/supabase/server',
                '@/infrastructure/repositories/*',
              ],
              message: 'Componentes client nao podem importar regras de negocio (src/domain) ou modulos server-only.',
            },
          ],
        },
      ],
    },
  },
  {
    // E2E testa somente pela interface/HTTP: sem regras de negocio nem modulos de runtime do app.
    files: ['e2e/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/domain/*', '@/app/*', '@/lib/*', '@/infrastructure/repositories/*', '@/infrastructure/supabase/server', '@/infrastructure/supabase/client'],
              message: 'Testes E2E devem exercitar a aplicacao pelo browser/HTTP, nao importar codigo interno.',
            },
          ],
        },
      ],
    },
  },
];

export default eslintConfig;
