import tseslint from 'typescript-eslint';

export default [
  {
    // .claude/factory: the bundles `workcell apply` writes for the factory of this repository.
    ignores: ['dist/**', 'bin/**', 'coverage/**', 'node_modules/**', '.claude/factory/**'],
  },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,js,mjs,cjs}'],
    rules: {
      complexity: ['error', 10],
    },
  },
];
