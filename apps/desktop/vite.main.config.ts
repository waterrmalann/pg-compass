import { defineConfig } from "vite";

// https://vitejs.dev/config
export default defineConfig({
  build: {
    rollupOptions: {
      // electron-store is ESM-only, so it is bundled into the CJS main
      // bundle instead of being require()d from node_modules at runtime.
      // ssh2 loads optional native helpers (cpu-features, sshcrypto) inside
      // try/catch; kept external so it resolves them from node_modules.
      external: ["pg", "pg-native", "node-pty", "ssh2"],
    },
  },
});
