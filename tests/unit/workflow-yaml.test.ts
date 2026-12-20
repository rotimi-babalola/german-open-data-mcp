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

  it("handles quoted strings, strip chomping, empty block scalars, and mid-scalar apostrophes", () => {
    const yaml = `
label: "CI: check #1" # trailing comment
single: 'it''s: ok #keep'
plain: Check user's CLI # note
items: [don't, ok]
stripped: |-
  line 1
  line 2
empty: |
next: 1
`;
    expect(parseWorkflowYaml(yaml)).toEqual({
      label: "CI: check #1",
      single: "it's: ok #keep",
      plain: "Check user's CLI",
      items: ["don't", "ok"],
      stripped: "line 1\nline 2",
      empty: "",
      next: 1,
    });
  });

  it("rejects over-indented compact sequence mapping entries", () => {
    expect(() =>
      parseWorkflowYaml("steps:\n  - name: Build CLI bundle\n      run: npm run build\n"),
    ).toThrow(/indentation/i);
  });

  it("rejects under-indented lines inside block scalars", () => {
    expect(() => parseWorkflowYaml("run: |\n    echo first\n  echo second\n")).toThrow(
      /block scalar indentation/i,
    );
  });

  it("rejects leading tabs in mapping and block scalar indentation", () => {
    expect(() => parseWorkflowYaml("name: CI\n\ton:\n\t\tpush:")).toThrow(/tab/i);
    expect(() => parseWorkflowYaml("run: |\n\techo hi\n")).toThrow(/tab/i);
    expect(() => parseWorkflowYaml("run: |\n  echo 1\n \techo 2\n")).toThrow(/tab/i);
  });

  it("rejects empty items in flow sequences", () => {
    expect(() => parseWorkflowYaml("matrix: [20, , 22]\n")).toThrow(/empty item/i);
  });

  it("rejects duplicate keys", () => {
    expect(() => parseWorkflowYaml("name: CI\nname: Duplicate\n")).toThrow(/duplicate/i);
  });

  it("rejects unclosed quotes and unclosed flow sequences", () => {
    expect(() => parseWorkflowYaml('name: "unclosed\n')).toThrow(/unclosed|quote/i);
    expect(() => parseWorkflowYaml("items: [1, 2\n")).toThrow(/unclosed/i);
  });

  it("rejects invalid mapping lines", () => {
    expect(() => parseWorkflowYaml("not a valid mapping line\n")).toThrow(/expected/i);
  });
});
