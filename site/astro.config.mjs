import sitemap from "@astrojs/sitemap";
import { defineConfig } from "astro/config";
import siteConfig from "./site.config.json" with { type: "json" };

export default defineConfig({
  site: siteConfig.origin,
  output: "static",
  trailingSlash: "always",
  build: {
    format: "directory",
  },
  i18n: {
    defaultLocale: "en",
    locales: ["en", "de"],
    routing: {
      prefixDefaultLocale: false,
    },
  },
  integrations: [
    sitemap({
      i18n: {
        defaultLocale: "en",
        locales: {
          en: "en",
          de: "de",
        },
      },
    }),
  ],
});
