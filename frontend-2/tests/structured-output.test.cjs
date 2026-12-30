const test = require("node:test");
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
