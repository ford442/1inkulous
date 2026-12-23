import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    // Generated or built output, the C++ tree, and the toolchains CI unpacks here.
    ignores: ['emsdk/**', 'emsdk-cache/**', 'ktx-software/**', 'dist/**', 'node_modules/**', 'cpp/**', 'src/wasm/core.js', 'src/wasm/core.wasm', 'src/assets/basis/basis_transcoder.js'],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['scripts/**/*.{mjs,js,ts}', 'server/**/*.{mjs,js}', 'vite.config.ts', 'eslint.config.js'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    rules: {
      // tsc's noUnusedLocals/noUnusedParameters already report these; an
      // underscore prefix opts out, matching TypeScript's own convention.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
)
