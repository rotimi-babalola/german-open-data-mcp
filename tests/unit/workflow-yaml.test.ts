import { describe, expect, it } from "vitest";
import { parseWorkflowYaml } from "../helpers/workflow-yaml.js";

describe("parseWorkflowYaml", () => {
  it("parses nested mappings, sequences, flow collections, scalars, and comments", () => {
    const yaml = `
# Top-level comment
name: CI

on:
  pull_request:
    branches:
      - main
  push:
    branches: [main]
  workflow_call:

permissions:
  contents: read

jobs:
  quality:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        node-version: [20, 22]
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Setup Node
        uses: actions/setup-node@v4
        with:
          node-version: \${{ matrix.node-version }}
          cache: npm
      - name: Verify shebang
        run: |
          test -f dist/cli.js
          head -n 1 dist/cli.js
`;

    const doc = parseWorkflowYaml(yaml);
    expect(doc).toEqual({
      name: "CI",
      on: {
        pull_request: { branches: ["main"] },
        push: { branches: ["main"] },
        workflow_call: null,
      },
      permissions: { contents: "read" },
      jobs: {
        quality: {
          "runs-on": "ubuntu-latest",
          strategy: {
            "fail-fast": false,
            matrix: {
              "node-version": [20, 22],
            },
          },
          steps: [
            { name: "Checkout", uses: "actions/checkout@v4" },
            {
              name: "Setup Node",
              uses: "actions/setup-node@v4",
              with: {
                "node-version": "${{ matrix.node-version }}",
                cache: "npm",
              },
            },
            {
              name: "Verify shebang",
              run: "test -f dist/cli.js\nhead -n 1 dist/cli.js\n",
            },
          ],
        },
      },
    });
  });

  it("handles flow mappings, quoted strings with colons/hashes, and block scalar chomping", () => {
    const yaml = `
permissions: { contents: read }
label: "CI: check #1"
single: 'it''s: ok #keep'
stripped: |-
  line 1
  line 2
folded: >
  hello
  world
`;

    expect(parseWorkflowYaml(yaml)).toEqual({
      permissions: { contents: "read" },
      label: "CI: check #1",
      single: "it's: ok #keep",
      stripped: "line 1\nline 2",
      folded: "hello world\n",
    });
  });

  it("rejects tab indentation, duplicate keys, unclosed quotes, and invalid mapping syntax", () => {
    expect(() => parseWorkflowYaml("name: CI\n\ton:\n\t\tpush:")).toThrow(/tab/i);
    expect(() => parseWorkflowYaml("name: CI\nname: Duplicate\n")).toThrow(/duplicate/i);
    expect(() => parseWorkflowYaml('name: "unclosed\n')).toThrow(/unclosed|quote/i);
    expect(() => parseWorkflowYaml("items: [1, 2\n")).toThrow(/unclosed|flow/i);
    expect(() => parseWorkflowYaml("not a valid mapping line\n")).toThrow(/invalid|expected/i);
  });
});
