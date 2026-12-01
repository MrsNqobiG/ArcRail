import desk from "../eslint.config.mjs";

/** The desk's rules, applied to this app on its own. */
export default [{ ignores: ["src/routeTree.gen.ts", ".tanstack/**", ".output/**", "dist/**"] }, ...desk];
