import { describe, expect, it } from "vitest";
import { parseWorkflowYaml } from "../helpers/workflow-yaml.js";

describe("parseWorkflowYaml", () => {
  it("parses nested mappings, sequences, flow lists, scalars, and literal blocks", () => {
    const yaml = `
# Top-level comment
name: CI
on:
  push:
    branches: [main]
  workflow_call:
jobs:
  quality:
    strategy:
      fail-fast: false
      matrix:
        node-version: [20, 22]
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Verify shebang
        run: |
          test -f dist/cli.js
          head -n 1 dist/cli.js
`;
    expect(parseWorkflowYaml(yaml)).toEqual({
      name: "CI",
      on: { push: { branches: ["main"] }, workflow_call: null },
      jobs: {
        quality: {
          strategy: { "fail-fast": false, matrix: { "node-version": [20, 22] } },
          steps: [
            { name: "Checkout", uses: "actions/checkout@v4" },
            { name: "Verify shebang", run: "test -f dist/cli.js\nhead -n 1 dist/cli.js\n" },
          ],
        },
      },
    });
  });

  it("handles quoted strings, chomping, folded scalars, and sequence block scalars", () => {
    const yaml = `
label: "CI: check #1" # trailing comment
single: 'it''s: ok #keep'
plain: Check user's CLI # note
items: [don't, ok]
stripped: |-
  line 1
  line 2
folded: >-
  hello
  world
empty: |
seqBlocks:
  - |
    echo ok
next: 1
`;
    expect(parseWorkflowYaml(yaml)).toEqual({
      label: "CI: check #1",
      single: "it's: ok #keep",
      plain: "Check user's CLI",
      items: ["don't", "ok"],
      stripped: "line 1\nline 2",
      folded: "hello world",
      empty: "",
      seqBlocks: ["echo ok\n"],
      next: 1,
    });
  });

  it("handles comments containing colons, flow mappings, and nested flow sequences with quotes", () => {
    const yaml = `
on:
  push:
    branches:
      - main # note: default branch
  workflow_call: {}
permissions: { contents: read }
matrix: [[1, "a]b"], 2]
`;
    expect(parseWorkflowYaml(yaml)).toEqual({
      on: { push: { branches: ["main"] }, workflow_call: {} },
      permissions: { contents: "read" },
      matrix: [[1, "a]b"], 2],
    });
  });

  it("preserves quoted scalar types while coercing plain booleans, numbers, and nulls", () => {
    expect(parseWorkflowYaml('a: "true"\nb: "20"\nc: "null"\nd: ~\ne: true\nf: 20\n')).toEqual({
      a: "true",
      b: "20",
      c: "null",
      d: null,
      e: true,
      f: 20,
    });
  });

  it("rejects malformed indentation and leading tabs", () => {
    expect(() =>
      parseWorkflowYaml("steps:\n  - name: Build CLI bundle\n      run: npm run build\n"),
    ).toThrow(/compact mappings|indent/i);
    expect(() => parseWorkflowYaml("run: |\n    echo first\n  echo second\n")).toThrow(
      /column|indent/i,
    );
    expect(() => parseWorkflowYaml("name: CI\n\ton:\n\t\tpush:")).toThrow(/tab/i);
    expect(() => parseWorkflowYaml("run: |\n\techo hi\n")).toThrow(/indent/i);
    expect(() => parseWorkflowYaml("run: |\n  echo 1\n \techo 2\n")).toThrow(/indent/i);
  });

  it("rejects unclosed quotes, unclosed flow sequences, and empty flow items", () => {
    expect(() => parseWorkflowYaml("matrix: [20, , 22]\n")).toThrow(/unexpected/i);
    expect(() => parseWorkflowYaml('name: "unclosed\n')).toThrow(/quote/i);
    expect(() => parseWorkflowYaml("items: [1, 2\n")).toThrow(/flow sequence|\]/i);
  });

  it("rejects duplicate keys", () => {
    expect(() => parseWorkflowYaml("name: CI\nname: Duplicate\n")).toThrow(/duplicate/i);
    expect(() => parseWorkflowYaml("permissions: { contents: read, contents: write }\n")).toThrow(
      /duplicate/i,
    );
  });

  it("rejects multi-document streams and non-mapping roots", () => {
    expect(() => parseWorkflowYaml("---\na: 1\n---\nb: 2\n")).toThrow(/single YAML document/i);
    expect(() => parseWorkflowYaml("not a mapping # note: colon\n")).toThrow(/top-level/i);
    expect(() => parseWorkflowYaml("- main\n")).toThrow(/top-level/i);
  });
});
