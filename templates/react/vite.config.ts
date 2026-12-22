import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "./",
  publicDir: false,
  envDir: false,
  css: { postcss: { plugins: [] } },
  plugins: [tailwindcss()],
});
