import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// These let an answer skip the check in src/route-rules.ts, or change the answers that errors.ts gives.
const SKIPS_SCHEMAS = [
  'serializer', 'setSerializerCompiler', 'setReplySerializer', 'setValidatorCompiler', 'setSchemaErrorFormatter', 'setSchemaController',
].map((property) => ({ property, message: 'It skips the declared schemas. See src/route-rules.ts.' }));
const ONLY_IN_ERRORS = ['setErrorHandler', 'setNotFoundHandler', 'hijack', 'raw']
  .map((property) => ({ property, message: 'Only src/errors.ts may do this, so that no answer skips the checks.' }));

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
      'no-restricted-properties': ['error', ...SKIPS_SCHEMAS, ...ONLY_IN_ERRORS],
      '@typescript-eslint/no-floating-promises': ['error', {
        // Node's test functions return a promise that the test runner itself waits for.
        allowForKnownSafeCalls: [
          { from: 'package', name: ['test', 'it', 'describe', 'suite'], package: 'node:test' },
        ],
      }],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/app.ts', 'src/route-rules.ts'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: "CallExpression[callee.property.name='addHook'][arguments.0.value='onSend']",
        message: 'This hook could replace an answer after its check. See src/route-rules.ts.',
      }],
    },
  },
  {
    files: ['src/errors.ts'],
    rules: { 'no-restricted-properties': ['error', ...SKIPS_SCHEMAS] },
  },
);
