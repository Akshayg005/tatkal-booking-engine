import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['node_modules/', 'coverage/']),
  {
    files: ['**/*.{js,mjs}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
  {
    files: ['**/*.ts'],
    // recommendedTypeChecked includes no-floating-promises, which catches a forgotten `await`.
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      // These switch off the response check in route-rules.ts for one answer or for every route.
      'no-restricted-properties': ['error', ...[
        'serializer', 'setSerializerCompiler', 'setReplySerializer', 'setValidatorCompiler',
      ].map((property) => ({ property, message: 'It skips the declared schemas. See src/route-rules.ts.' }))],
      '@typescript-eslint/no-floating-promises': ['error', {
        // Node's test functions return a promise that the test runner itself waits for.
        allowForKnownSafeCalls: [
          { from: 'package', name: ['test', 'it', 'describe', 'suite'], package: 'node:test' },
        ],
      }],
    },
  },
);
