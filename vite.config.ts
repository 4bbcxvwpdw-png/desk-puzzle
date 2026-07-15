import { defineConfig } from 'vite';

// base: './' makes the build output relocatable — it works from any
// GitHub Pages subpath (https://user.github.io/repo/) with no config change.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
  },
});
