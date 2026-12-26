import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // The forge scene (three.js) is a separate file, fetched only for the sign-in and home pages.
  build: { outDir: "dist", sourcemap: false, assetsInlineLimit: 0, cssCodeSplit: false, chunkSizeWarningLimit: 700 },
  // Keep the browser's Host header (changeOrigin: false). The string shorthand rewrites it to 127.0.0.1:7860, and the
  // server's same-origin check then refuses every POST, because the Origin (localhost:5173) no longer matches.
  server: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:7860", changeOrigin: false } } },
  test: { environment: "jsdom", globals: true, setupFiles: ["./src/test-setup.ts"], css: false },
});
