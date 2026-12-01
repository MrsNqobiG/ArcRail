/**
 * kit-app cloud entry point: the app on a private loopback port, the desk's key gate on the one public port ($PORT).
 * If either stops, the whole container stops, so the host restarts both together.
 */
import { spawn } from "node:child_process";

if (!process.env.ARC_LINK_KEY || process.env.ARC_LINK_KEY.length < 32) {
  console.error("ARC_LINK_KEY (32+ characters) must be set as a secret. Refusing to start without the gate's key.");
  process.exit(1);
}
const publicPort = process.env.PORT || "8080";
const run = (args, env) => {
  const p = spawn(process.execPath, args, { stdio: "inherit", env: { ...process.env, ...env } });
  p.on("exit", (code) => {
    console.error(`${args.at(-1)} exited (${code}); stopping.`);
    process.exit(code ?? 1);
  });
  return p;
};
run([".output/server/index.mjs"], { HOST: "127.0.0.1", PORT: "3000", NITRO_HOST: "127.0.0.1", NITRO_PORT: "3000" });
run(["../scripts/test-link.ts"], { ARC_LINK_HOST: "0.0.0.0", ARC_LINK_PORT: publicPort, ARC_APP_PORT: "3000" });
