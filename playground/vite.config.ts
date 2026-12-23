import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const proxy = {
  "/quoter/testnet": {
    target: "https://intents.dev.tao.com",
    changeOrigin: true,
    rewrite: (path: string) => path.slice("/quoter/testnet".length),
  },
};

export default defineConfig({
  // The dev Quoter's CORS allows no localhost page, so the browser reaches it through this server.
  server: { proxy },
  preview: { proxy },
  plugins: [react()],
  // The SDK from source, so a change to ../src shows here without a build. viem comes from the root node_modules, so
  // the SDK and this page share one copy.
  resolve: { alias: { "@tao.com/intents-sdk": fileURLToPath(new URL("../src/index.ts", import.meta.url)) } },
});
