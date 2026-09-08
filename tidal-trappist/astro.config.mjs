// @ts-check
import { defineConfig } from 'astro/config';
import tailwindcss from "@tailwindcss/vite";

// https://astro.build/config
export default defineConfig({
  i18n: {
      defaultLocale: "lv",
      locales: ["lv", "en"],
      routing: {
        prefixDefaultLocale: false, // /  -> lv, /en/ -> en
      },
    },
  vite: {
      plugins: [tailwindcss()],
    },
    server: {
    host: true, // or '0.0.0.0'
  },
});
