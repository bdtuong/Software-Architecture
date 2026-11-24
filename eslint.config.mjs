import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/**', 'fe/dist/**', 'fe/node_modules/**', 'coverage/**', 'node_modules/**', 'src/generated/**'],
  },
  ...tseslint.configs.recommended,
);
