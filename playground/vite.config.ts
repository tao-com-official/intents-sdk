import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // The SDK from source, so a change to ../src shows here without a build. viem comes from the root node_modules, so
  // the SDK and this page share one copy.
  resolve: { alias: { "@tao.com/intents-sdk": fileURLToPath(new URL("../src/index.ts", import.meta.url)) } },
});
