import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  base: "./",
  publicDir: false,
  envDir: false,
  css: { postcss: { plugins: [] } },
  plugins: [vue(), tailwindcss()],
});
