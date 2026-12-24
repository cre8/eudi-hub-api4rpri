import { defineConfig } from 'vite';

// BASE_PATH serves the site from below a path; /api/ is then expected there as well.
const base = process.env.BASE_PATH ?? '/';

// What the Worker does on the deployed site (worker/index.ts), without its cache.
const proxy = {
  [`${base}api/`]: {
    target: process.env.MIRROR_URL ?? 'https://registrar.eudi-wallet.dev',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(`${base}api/`, '/x/'),
  },
};

export default defineConfig({ base, server: { proxy }, preview: { proxy } });
