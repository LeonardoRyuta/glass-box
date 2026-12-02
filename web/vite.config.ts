import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// GitHub Pages serves the app under /glass-box/.
export default defineConfig({
  base: process.env.GLASS_BOX_BASE ?? "/glass-box/",
  plugins: [react()],
  build: { target: "es2022" },
});
