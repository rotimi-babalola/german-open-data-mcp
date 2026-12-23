import { builtinModules } from "node:module";
import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

const bareNodeBuiltins = builtinModules.filter((mod) => !mod.startsWith("_"));

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "site/dist/**",
      "site/.astro/**",
      "site/node_modules/**",
      "site/**/*.astro",
      "coverage/**",
      ".wrangler/**",
      "node_modules/**",
      "src/types/worker-configuration.d.ts",
      "worker-configuration.d.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["site/scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        Buffer: "readonly",
        console: "readonly",
        process: "readonly",
      },
    },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/worker.ts"],
    rules: {
      "no-console": ["error", { allow: ["error", "warn"] }],
    },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/cli.ts", "src/cli/**/*.ts"],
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
      "no-restricted-syntax": [
        "error",
        {
          selector: "ImportExpression[source.value=/^node:/]",
          message:
            "Shared Web-Standard and Worker modules must not dynamically import 'node:*' built-ins. Confine Node APIs to src/cli.ts.",
        },
        {
          selector:
            "MemberExpression[object.name='globalThis'][property.name=/^(process|Buffer)$/]",
          message:
            "Shared Web-Standard and Worker modules must not access globalThis.process or globalThis.Buffer. Confine Node globals to src/cli.ts.",
        },
      ],
    },
  },
  eslintConfigPrettier,
);
