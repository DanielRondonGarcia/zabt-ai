// SPDX-License-Identifier: AGPL-3.0-only
﻿const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");
const file = path.resolve(__dirname, "../app/components/mermaid-diagram.tsx");
let current;
const react = {
  useId: () => ":id:",
  useRef: (value) => {
    const i = current.i++;
    return (current.hooks[i] ??= { current: value });
  },
  useState: (value) => {
    const owner = current,
      i = owner.i++;
    owner.hooks[i] ??= value;
    return [
      owner.hooks[i],
      (v) => {
        owner.hooks[i] = v;
      },
    ];
  },
  useEffect: (fn, deps) => {
    const owner = current,
      i = owner.i++;
    const old = owner.hooks[i];
    if (!old || deps.some((x, n) => x !== old.deps[n])) {
      old?.cleanup?.();
      owner.effects.push(() => {
        owner.hooks[i] = { deps, cleanup: fn() };
      });
    }
  },
};
const calls = [];
let fail = false,
  blocked;
const mermaid = {
  initialize: (options) => assert.equal(options.securityLevel, "strict"),
  render: async (id, code) => {
    calls.push({ id, code });
    if (code === "slow" && blocked) await blocked;
    if (fail) throw Error("invalid");
    return { svg: `<svg id="${id}">${code}</svg>` };
  },
};
const m = new Module(file, module);
m.filename = file;
m.paths = Module._nodeModulePaths(path.dirname(file));
const original = m.require.bind(m);
m.require = (name) =>
  name === "react"
    ? react
    : name === "react/jsx-runtime"
    ? { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) }
    : name === "lucide-react"
    ? { Loader2: () => null }
    : name === "mermaid"
    ? { default: mermaid, __esModule: true }
    : original(name);
m._compile(
  ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText,
  file,
);
const instance = () => ({ hooks: [], effects: [], i: 0 });
const render = (owner, code) => {
  owner.i = 0;
  current = owner;
  const result = m.exports.MermaidDiagram({ code });
  owner.effects.splice(0).forEach((fn) => fn());
  return result;
};
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const step = async (owner, code) => {
  render(owner, code);
  await flush();
  return render(owner, code);
};

test("reuses recent successful renders within one instance, not across instances", async () => {
  calls.length = 0;
  const a = instance(),
    b = instance();
  await step(a, "A");
  await step(a, "B");
  await step(a, "A");
  await step(b, "A");
  console.log(`Mermaid A-B-A plus another instance: ${calls.length} render calls`);
  assert.equal(calls.length, 3);
  assert.notEqual(calls[0].id, calls[2].id);
});
test("does not cache failures and evicts old entries", async () => {
  calls.length = 0;
  const a = instance();
  fail = true;
  await step(a, "bad");
  fail = false;
  await step(a, "other");
  await step(a, "bad");
  assert.equal(calls.filter((x) => x.code === "bad").length, 2);
  for (let i = 0; i < 10; i++) await step(a, `entry${i}`);
  await step(a, "bad");
  assert.equal(calls.filter((x) => x.code === "bad").length, 3);
});

test("a late stale render cannot replace the current source", async () => {
  let release;
  blocked = new Promise((resolve) => {
    release = resolve;
  });
  const a = instance();
  render(a, "slow");
  await flush();
  await step(a, "fast");
  release();
  await flush();
  const figure = render(a, "fast");
  assert.equal(figure.props.children[1].props.dangerouslySetInnerHTML.__html.includes("fast"), true);
  blocked = null;
});
