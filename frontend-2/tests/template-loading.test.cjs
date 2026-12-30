// SPDX-License-Identifier: AGPL-3.0-only
﻿const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");

function loadComponent(name, request) {
  const file = path.resolve(__dirname, "../app/components", `${name}.tsx`);
  const source = fs.readFileSync(file, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const states = [];
  const effects = [];
  let cursor = 0;
  const fakeReact = {
    ...React,
    useState(initial) {
      const i = cursor++;
      if (!(i in states)) states[i] = initial;
      return [
        states[i],
        (value) => {
          states[i] = typeof value === "function" ? value(states[i]) : value;
        },
      ];
    },
    useEffect(effect) {
      effects.push(effect);
    },
  };
  const instance = new Module(file, module);
  instance.filename = file;
  instance.paths = Module._nodeModulePaths(path.dirname(file));
  const original = Module._load;
  try {
    Module._load = function (id, parent, main) {
      if (id === "react") return fakeReact;
      if (id === "next/navigation") return { useRouter: () => ({ push() {} }) };
      if (id === "@/app/lib/api") return { getTemplates: request };
      if (id.startsWith("@/app/components/ui/")) return new Proxy({}, { get: () => () => null });
      return original.call(this, id, parent, main);
    };
    instance._compile(compiled, file);
  } finally {
    Module._load = original;
  }
  const component = instance.exports[name === "summary-toolbar" ? "SummaryToolbar" : "TemplateSelector"];
  component({ meeting: {}, currentTemplateId: null });
  return { states, effects };
}

for (const component of ["summary-toolbar", "template-selector"]) {
  test(`${component} loads templates on mount and clears loading after completion`, async () => {
    let resolve;
    let calls = 0;
    const request = () => {
      calls++;
      return new Promise((r) => {
        resolve = r;
      });
    };
    const { states, effects } = loadComponent(component, request);
    assert.equal(states[1], true);
    effects.forEach((effect) => effect());
    assert.equal(calls, 1);
    assert.equal(states[1], true);
    const templates = [{ id: 7, name: "Example", template_type: "built_in" }];
    resolve(templates);
    await new Promise(setImmediate);
    assert.deepEqual(states[0], templates);
    assert.equal(states[1], false);
  });
}
