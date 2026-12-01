import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

/**
 * Loopback only: this app can sign. The dev server is never exposed. The production build (nitro) also binds to
 * loopback; in the cloud the key gate in front of it is the only public door.
 */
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
  plugins: [tailwindcss(), tanstackStart(), ...(command === "build" ? [nitro()] : []), viteReact()],
}));
