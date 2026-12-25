// @ts-check
import tseslint from 'typescript-eslint';
import eslintPluginPrettier from 'eslint-plugin-prettier/recommended';
import sonarjs from 'eslint-plugin-sonarjs';
import importPlugin from 'eslint-plugin-import-x';
import globals from 'globals';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * ESLint config — Nest backend (mirrors inite-brain-service).
 *
 * Quality gates (DRY / SOLID / Clean Architecture / anti-god-file),
 * treated as ERRORS (CI red). Raising a ceiling is the wrong knob —
 * split the offender instead. Pre-existing violations carry a
 * grep-able `eslint-disable` + TODO so the debt is tracked, not hidden.
 *
 *   - max-lines (300)              — god-file ceiling; split, don't grow.
 *   - max-lines-per-function (200) — god-function ceiling.
 *   - max-classes-per-file (1)     — one @Injectable per file (SRP).
 *   - max-params (3)               — past 3, pass a typed options object /
 *     contract (one per file). The ONLY exceptions are framework injection
 *     points that can't be options objects — NestJS DI constructors and
 *     decorated route handlers (@Body/@Req/@Res/@Param/@Query) — which carry a
 *     grep-able `eslint-disable max-params` + reason. Pre-existing service-
 *     method violations carry a `TODO(par-max)` disable until refactored.
 *   - complexity (12)              — cyclomatic complexity per fn.
 *   - sonarjs/cognitive-complexity (30) — readability-weighted variant.
 *   - sonarjs/no-identical-functions / no-duplicated-branches — DRY.
 *   - import-x/no-restricted-paths — controllers must not import the DB
 *     layer (src/prisma) directly; business logic lives in services. And
 *     src/common must not import a feature folder: it sits below them.
 *
 * Test files are exempt from size/complexity gates (Arrange/Act/Assert
 * legitimately inflates length and duplication).
 */

const sizeGates = {
  'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
  'max-lines-per-function': [
    'error',
    { max: 200, skipBlankLines: true, skipComments: true, IIFEs: true },
  ],
  'max-classes-per-file': ['error', 1],
  'max-params': ['error', 3],
  complexity: ['error', 12],
  'sonarjs/cognitive-complexity': ['error', 30],
};

// Controllers MUST NOT import the DB layer directly. A controller
// is HTTP plumbing; queries belong in a service so the next caller
// (cron / MCP / another controller) can reuse them.
const controllerZone = {
  target: './src/**/*.controller.ts',
  from: './src/prisma',
  message:
    'Controllers MUST NOT import from src/prisma directly. Move the query into a service and inject the service instead.',
};

// src/common is below the features: it may import itself, src/prisma and
// src/types, and nothing else under src. The feature folders are read from
// the tree, so a new one is covered the day it is added.
const BELOW_FEATURES = ['common', 'prisma', 'types'];
const featureFolders = readdirSync(new URL('./src', import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !BELOW_FEATURES.includes(entry.name))
  .map((entry) => `./src/${entry.name}`);
const commonZone = {
  target: './src/common',
  from: featureFolders,
  message:
    'src/common MUST NOT import a feature folder. Move the shared piece down into src/common, or pass it in.',
};

// The files under src/common that still import a feature. The list is the
// baseline of src/common/__tests__/dependency-direction.spec.ts, which names
// each import with its reason and fails when an entry is added; a file leaves
// this list when its last entry leaves that one.
const commonBaseline = JSON.parse(
  readFileSync(new URL('./src/common/dependency-direction.baseline.json', import.meta.url), 'utf8'),
);
const commonFilesStillImportingFeatures = [
  ...new Set(
    Object.keys(commonBaseline.commonToFeature).map((edge) => `src/${edge.split(' -> ')[0]}`),
  ),
];

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'coverage/**',
      'generated/**',
      // sub-projects / non-source with their own toolchains
      'frontend/**',
      'packages/**',
      'scripts/**',
      'prisma/**',
    ],
  },
  ...tseslint.configs.recommended,
  eslintPluginPrettier,
  {
    plugins: {
      sonarjs: sonarjs,
      'import-x': importPlugin,
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.jest },
      parserOptions: {
        // Type-aware linting: enables async-safety rules (no-floating-promises,
        // no-misused-promises) that need type info. tsconfig.eslint.json covers
        // src + test so every linted file belongs to a project.
        project: './tsconfig.eslint.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: {
      'import-x/resolver': {
        node: { extensions: ['.ts', '.js'] },
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-empty-object-type': 'off',
      'prefer-const': 'warn',
      'prettier/prettier': 'off', // formatting handled by `npm run format`

      // ── Clean architecture / DRY hard gates ──────────────────────
      'import-x/no-restricted-paths': ['error', { zones: [controllerZone, commonZone] }],
      'sonarjs/no-identical-functions': 'error',
      'sonarjs/no-duplicated-branches': 'error',

      // ── Async safety (type-aware) ────────────────────────────────
      // A promise that isn't awaited/void/caught is a silent failure on an
      // auth path. no-misused-promises catches async fns passed where a sync
      // callback is expected (e.g. an async Express handler that drops errors).
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',

      ...sizeGates,
    },
  },
  {
    // The direction rule is about what ships: a test or a fixture under
    // src/common may build the feature it exercises. So may the files the
    // baseline still excuses.
    files: [
      'src/common/**/__tests__/**',
      'src/common/**/*.spec.ts',
      'src/common/**/*.test-fixture.ts',
      ...commonFilesStillImportingFeatures,
    ],
    rules: {
      'import-x/no-restricted-paths': ['error', { zones: [controllerZone] }],
    },
  },
  {
    files: ['test/**/*.ts', '**/*.spec.ts', '**/*.unit-spec.ts'],
    rules: {
      'max-lines': 'off',
      'max-lines-per-function': 'off',
      'max-classes-per-file': 'off',
      'max-params': 'off',
      complexity: 'off',
      'sonarjs/cognitive-complexity': 'off',
      'sonarjs/no-identical-functions': 'off',
      'sonarjs/no-duplicated-branches': 'off',
    },
  },
);
