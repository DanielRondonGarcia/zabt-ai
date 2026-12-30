// SPDX-License-Identifier: AGPL-3.0-only
﻿const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const file = path.resolve(__dirname, "../app/components/structured-output-renderer.tsx");
const source = fs.readFileSync(file, "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
    target: ts.ScriptTarget.ES2020,
  },
}).outputText;
const mod = new Module(file, module);
mod.filename = file;
mod.paths = Module._nodeModulePaths(path.dirname(file));
const load = Module._load;
try {
  Module._load = function (name, parent, main) {
    if (name === "@/app/components/ui/button")
      return { Button: (props) => React.createElement("button", props) };
    return load.call(this, name, parent, main);
  };
  mod._compile(compiled, file);
} finally {
  Module._load = load;
}
const { StructuredOutputRenderer } = mod.exports;
const render = (layoutHint, data) =>
  renderToStaticMarkup(
    React.createElement(StructuredOutputRenderer, {
      data,
      layoutHint,
      status: "completed",
      meetingType: "other",
    }),
  );
const rows = Array.from({ length: 1000 }, (_, i) => ({
  title: `Row ${i}`,
  ...(i === 999 ? { last_column: "final value" } : {}),
}));

test("bounds initial table rows while preserving columns discovered in later rows", () => {
  const html = render("table", { items: rows });
  const count = (html.match(/<tr/g) || []).length;
  console.log(`table initial tr count: ${count}`);
  assert.ok(count <= 101, `initial table has ${count} rows`);
  assert.match(html, /last column/);
  assert.match(html, /Show more/);
  assert.doesNotMatch(html, /Row 999/);
});
test("bounds initial cards, list and column entries with accessible expansion", () => {
  for (const [layout, data] of [
    ["cards", { items: rows }],
    ["list", rows],
    ["columns", { ideas: rows }],
  ]) {
    const html = render(layout, data);
    assert.match(html, /Show more/, layout);
    assert.match(html, /<button/, layout);
    assert.doesNotMatch(html, /Row 999/, layout);
  }
});
test("small outputs retain their content without expansion controls", () => {
  for (const [layout, data] of [
    ["cards", { items: rows.slice(0, 2) }],
    ["list", rows.slice(0, 2)],
    ["table", { items: rows.slice(0, 2) }],
    ["columns", { ideas: rows.slice(0, 2) }],
  ]) {
    const html = render(layout, data);
    assert.match(html, /Row 1/, layout);
    assert.doesNotMatch(html, /Show more/, layout);
  }
});
test("bounds nested collections and preserves access to nested objects", () => {
  const html = render("list", {
    notes: Array.from({ length: 1000 }, (_, i) => `Note ${i}`),
    details: { child: { message: "nested detail" } },
  });
  assert.match(html, /Show more/);
  assert.doesNotMatch(html, /Note 999/);
  assert.match(html, /nested detail/);
});

test("expansion exposes the final row through the real component handlers", () => {
  let limit = 50;
  const fakeReact = {
    ...React,
    useState: () => [
      limit,
      (update) => {
        limit = update(limit);
      },
    ],
  };
  const instance = new Module(file, module);
  instance.filename = file;
  instance.paths = Module._nodeModulePaths(path.dirname(file));
  try {
    Module._load = function (name, parent, main) {
      if (name === "react") return fakeReact;
      if (name === "@/app/components/ui/button")
        return { Button: (props) => React.createElement("button", props) };
      return load.call(this, name, parent, main);
    };
    instance._compile(compiled, file);
  } finally {
    Module._load = load;
  }
  function visit(node, output = { text: "", buttons: [] }) {
    if (node == null || typeof node === "boolean") return output;
    if (Array.isArray(node)) {
      node.forEach((child) => visit(child, output));
      return output;
    }
    if (typeof node !== "object") {
      output.text += String(node);
      return output;
    }
    if (typeof node.type === "function") return visit(node.type(node.props), output);
    if (node.type === "button") output.buttons.push(node.props);
    return visit(node.props?.children, output);
  }
  const tree = () =>
    visit(
      React.createElement(instance.exports.StructuredOutputRenderer, {
        data: { items: rows },
        layoutHint: "table",
        status: "completed",
        meetingType: "other",
      }),
    );
  for (let i = 0; i < 19; i++) {
    const current = tree();
    const more = current.buttons.find((button) =>
      String(button.children?.[0] || button.children).includes("Show more"),
    );
    assert.ok(more, `missing expansion at ${limit}`);
    more.onClick();
  }
  const final = tree();
  assert.match(final.text, /Row 999/);
  assert.match(final.text, /final value/);
  assert.equal(final.buttons.length, 0);
});

test("bounds large sets of table and layout columns", () => {
  const many = Object.fromEntries(
    Array.from({ length: 1000 }, (_, i) => [`field_${i}`, [`value ${i}`]]),
  );
  for (const [layout, data] of [
    ["table", { items: [many] }],
    ["columns", many],
    ["list", many],
  ]) {
    const html = render(layout, data);
    assert.match(html, /Show more/);
    assert.doesNotMatch(html, /field 999/);
  }
});

test("supports unknown values in structured card fields without dropping nested content", () => {
  const html = render("cards", {
    items: [
      {
        title: { text: "nested title" },
        acceptance_criteria: ["ordinary", { detail: "nested criterion" }],
      },
    ],
  });
  assert.match(html, /nested title/);
  assert.match(html, /nested criterion/);
});

test("keeps expansion buttons outside lists, including mixed nested arrays", () => {
  const html = render("list", {
    notes: ["intro", Array.from({ length: 100 }, (_, i) => `nested ${i}`)],
  });
  assert.match(html, /nested 49/);
  assert.match(html, /Show more/);
  assert.doesNotMatch(html, /<ul[^>]*>\s*<button/);
  assert.doesNotMatch(html, /<\/li>\s*<button/);
});
