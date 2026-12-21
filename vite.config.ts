import { defineConfig } from 'vite';

// BASE_PATH lets GitHub Pages serve the site from /<repo>/.
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
});
