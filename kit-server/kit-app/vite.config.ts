import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

/**
 * Loopback only: this app can sign. The dev server is never exposed. The production build (nitro) also binds to
 * loopback; in the cloud the key gate in front of it is the only public door.
 */
/**
 * Circle packages the server must load as installed, not bundled: bundling turns their CommonJS parts into ES modules
 * that fail with "exports is not defined", which stopped every chain check in the cloud copy (see build test).
 */
export const CIRCLE_UNBUNDLED = ["@circle-fin/app-kit*", "@circle-fin/developer-controlled-wallets*", "@circle-fin/adapter-solana-kit*"];

export default defineConfig(({ command }) => ({
  server: {
    host: "127.0.0.1",
    port: 3100,
    strictPort: true,
    // Only this app, the desk's shared source and the shared packages may be served. Never .env or .data.
    fs: {
      strict: true,
      allow: [".", "../src", "../node_modules"],
      deny: [".env", ".env.*", "**/.env*", "**/.data/**", "**/.git/**", "*.{crt,pem,key}"],
    },
  },
  resolve: { tsconfigPaths: true },
  plugins: [tailwindcss(), tanstackStart(), ...(command === "build" ? [nitro({ traceDeps: CIRCLE_UNBUNDLED })] : []), viteReact()],
}));
