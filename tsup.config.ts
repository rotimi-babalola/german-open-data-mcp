import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/cli.ts"],
  tsconfig: "tsconfig.node.json",
  format: ["esm"],
  target: "node20",
  outDir: "dist",
  clean: true,
  dts: true,
  splitting: false,
  sourcemap: true,
  banner: {
    js: "#!/usr/bin/env node",
  },
});
