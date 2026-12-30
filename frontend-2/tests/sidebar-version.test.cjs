// SPDX-License-Identifier: AGPL-3.0-only
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

function renderSidebar(version) {
  const file = path.resolve(__dirname, "../app/components/sidebar.tsx");
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      target: ts.ScriptTarget.ES2020,
    },
  });
  const mocks = {
    "next/navigation": { usePathname: () => "/" },
    "next/link": "a",
    "@/app/lib/api": {},
    "@/app/components/profile-menu": { ProfileMenu: "div" },
    "@/app/components/theme-toggle": { ThemeToggle: () => "Light mode" },
  };
  const exports = {};
  const load = (id) => mocks[id] ?? require(id);
  new Function("exports", "require", "process", outputText)(
    exports, load, { env: { NEXT_PUBLIC_APP_VERSION: version } },
  );
  return renderToStaticMarkup(React.createElement(exports.Sidebar));
}

test("sidebar displays the release tag below the theme switch", () => {
  const html = renderSidebar("v2.3.41");
  assert.match(html, /Light mode.*Version.*v2\.3\.41.*<\/aside>/s);
  assert.match(html, /href="\/settings"/);
});

test("unversioned builds do not pretend to be a release", () => {
  assert.match(renderSidebar(), /Light mode.*Development/s);
});
