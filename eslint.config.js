import tseslint from 'typescript-eslint';

export default [
  {
    ignores: ['dist/**', 'bin/**', 'coverage/**', 'node_modules/**'],
  },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,js,mjs,cjs}'],
    rules: {
      complexity: ['error', 10],
    },
  },
];
