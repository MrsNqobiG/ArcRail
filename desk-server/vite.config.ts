import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

/**
 * Local-first. The dev server binds to loopback only: the desk holds signing
 * keys, so it must not be reachable from the network by default.
 */
/**
 * Circle packages the server must load as installed, not bundled: bundled, their CommonJS parts fail with
 * "exports is not defined" in the production build (kit actions, swap, bridge). Guarded by src/desk/build.test.ts.
 */
export const CIRCLE_UNBUNDLED = ["@circle-fin/app-kit*", "@circle-fin/developer-controlled-wallets*", "@circle-fin/adapter-solana-kit*"];

export default defineConfig(({ command }) => ({
  server: { host: "127.0.0.1", port: 8080, strictPort: true },
  preview: { host: "127.0.0.1", port: 8081, strictPort: true },
  resolve: { tsconfigPaths: true },
  plugins: [tailwindcss(), tanstackStart(), ...(command === "build" ? [nitro({ traceDeps: CIRCLE_UNBUNDLED })] : []), viteReact()],
}));
