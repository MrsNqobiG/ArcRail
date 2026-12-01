/**
 * Publishes kit-app for Render to the PUBLIC repo MrsNqobiG/ArcRail, branch mvp/kit-app, folder kit-server/.
 * Built from a pinned commit with `git archive` (never the working folder), so .env, .data, keys and half-finished
 * edits cannot be sent. kit-server/ holds only what the build needs: the root package files, the desk's src/
 * (kit-app reuses its pure parts and the key gate), the gate script and kit-app itself, plus a Dockerfile and
 * .dockerignore at its root. This checkout's branch is never switched: the push goes through a temporary clone.
 *   node kit-app/scripts/publish-render.mjs [commit]     (default: HEAD)
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = "https://github.com/MrsNqobiG/ArcRail.git";
const BRANCH = "mvp/kit-app";
const FOLDER = "kit-server";
const PATHS = ["package.json", "package-lock.json", "src", "scripts/test-link.ts", "kit-app"];
const FORBIDDEN = /(^|\/)(\.env(\..*)?|\.data|.*\.(pem|key|crt)|arc-keys\.json|kit-app-test-customer\.json)$/i;

const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const sha = git(["rev-parse", "--verify", `${process.argv[2] || "HEAD"}^{commit}`]);
const dir = mkdtempSync(join(tmpdir(), "kit-publish-"));
try {
  const clone = join(dir, "repo");
  execFileSync("git", ["clone", "--depth", "1", "--no-single-branch", REPO, clone], { stdio: "inherit" });
  const exists = git(["ls-remote", "--heads", "origin", BRANCH], clone) !== "";
  if (exists) git(["checkout", BRANCH], clone);
  else git(["checkout", "--orphan", BRANCH], clone);
  rmSync(join(clone, FOLDER), { recursive: true, force: true });
  const out = join(clone, FOLDER);
  mkdirSync(out, { recursive: true });
  const tar = join(dir, "src.tar");
  execFileSync("git", ["archive", "--format=tar", "-o", tar, sha, ...PATHS]);
  // Relative paths: a Windows drive letter ("C:") makes some tar builds think it is a remote host.
  execFileSync("tar", ["-xf", "src.tar", "-C", join("repo", FOLDER)], { cwd: dir });
  copyFileSync(join(out, "kit-app", "Dockerfile"), join(out, "Dockerfile"));
  copyFileSync(join(out, "kit-app", "cloud.dockerignore"), join(out, ".dockerignore"));
  // Refuse to publish anything that looks like a secret.
  const walk = (d, rel = "") => readdirSync(d).flatMap((n) => {
    const r = rel ? `${rel}/${n}` : n;
    return statSync(join(d, n)).isDirectory() ? walk(join(d, n), r) : [r];
  });
  const bad = walk(out).filter((f) => FORBIDDEN.test(f));
  if (bad.length) throw new Error(`Refusing to publish: ${bad.join(", ")}`);
  if (!existsSync(join(out, "kit-app", "src", "contracts", "built.json"))) throw new Error("kit-app's built contracts are missing.");
  git(["add", "-A", FOLDER], clone);
  if (git(["status", "--porcelain"], clone) === "") {
    console.log(`Nothing new to publish: ${BRANCH} already has kit-app at this version.`);
  } else {
    git(["-c", "user.name=MrsNqobiG", "-c", "user.email=MrsNqobiG@users.noreply.github.com", "commit", "-m", `kit-server: kit-app at ${sha.slice(0, 7)}`], clone);
    execFileSync("git", ["push", "origin", `HEAD:refs/heads/${BRANCH}`], { cwd: clone, stdio: "inherit" });
    console.log(`Published kit-app ${sha.slice(0, 7)} to ${BRANCH}/${FOLDER}. Render rebuilds it on its own.`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
