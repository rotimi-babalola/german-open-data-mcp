import { builtinModules } from "node:module";
import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

const bareNodeBuiltins = builtinModules.filter((mod) => !mod.startsWith("_"));

export default tseslint.config(
  {
    ignores: ["dist/**", "coverage/**", ".wrangler/**", "node_modules/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.ts"],
    ignores: ["src/cli.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: bareNodeBuiltins.map((mod) => ({
            name: mod,
            message:
              "Shared Web-Standard and Worker modules must not import Node.js built-ins. Confine Node APIs to src/cli.ts.",
          })),
          patterns: [
            {
              group: ["node:*"],
              message:
                "Shared Web-Standard and Worker modules must not import 'node:*' built-ins. Confine Node APIs to src/cli.ts.",
            },
          ],
        },
      ],
      "no-restricted-globals": [
        "error",
        {
          name: "process",
          message:
            "Shared Web-Standard and Worker modules must not access 'process'. Confine process.argv and process.env to src/cli.ts.",
        },
        {
          name: "Buffer",
          message:
            "Shared Web-Standard and Worker modules must not use Node 'Buffer'. Use Web-Standard Uint8Array or TextEncoder/TextDecoder.",
        },
      ],
    },
  },
  eslintConfigPrettier,
);
