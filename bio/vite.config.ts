import { defineConfig } from "vite";

export default defineConfig({
  // A bio usa os tokens do design system em ../design (fora desta pasta)
  server: { fs: { allow: [".."] } },
  // Não herda o PostCSS/Tailwind do site (postcss.config.js na raiz do repositório)
  css: { postcss: {} },
});
