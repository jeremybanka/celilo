import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://celilo.computer',
  trailingSlash: 'never',
  build: {
    format: 'directory',
  },
});
