// SPDX-License-Identifier: AGPL-3.0-only
﻿const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");
function harness(name, configured = true) {
  const file = path.resolve(__dirname, `../components/analytics/${name}.tsx`);
  const callbacks = new Map();
  let next = 0,
    initialized = 0,
    imports = 0,
    cleanup,
    state = false,
    mounted = false;
  const browser = (global.window = {
    requestIdleCallback: (fn) => {
      callbacks.set(++next, fn);
      return next;
    },
    cancelIdleCallback: (id) => callbacks.delete(id),
    setTimeout,
    clearTimeout,
  });
  const envName =
    name === "google-analytics" ? "NEXT_PUBLIC_GA_MEASUREMENT_ID" : "NEXT_PUBLIC_CLARITY_PROJECT_ID";
  if (configured) process.env[envName] = "test-id";
  else delete process.env[envName];
  const mod = new Module(file, module);
  mod.filename = file;
  mod.paths = Module._nodeModulePaths(path.dirname(file));
  const load = mod.require.bind(mod);
  mod.require = (id) =>
    id === "react"
      ? {
          useEffect: (fn) => {
            if (!mounted) cleanup = fn();
          },
          useState: () => [
            state,
            (value) => {
              state = value;
            },
          ],
          useRef: (value) => ({ current: value }),
        }
      : id === "react/jsx-runtime"
      ? {
          jsx: (type, props) => ({ type, props }),
          jsxs: (type, props) => ({ type, props }),
          Fragment: "fragment",
        }
      : id === "next/script"
      ? { default: () => null, __esModule: true }
      : id === "@microsoft/clarity"
      ? (imports++, { default: { init: () => initialized++ }, __esModule: true })
      : load(id);
  mod._compile(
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
  const component = mod.exports[name === "google-analytics" ? "GoogleAnalytics" : "ClarityProvider"];
  const result = component();
  mounted = true;
  return {
    result,
    callbacks,
    rerender: () => component(),
    cleanup: () => {
      global.window = browser;
      cleanup?.();
    },
    idle: () => {
      global.window = browser;
      const pending = [...callbacks.values()];
      callbacks.clear();
      pending.forEach((fn) => fn());
    },
    counts: () => ({ imports, initialized }),
  };
}
test("configured analytics defer immediate work and cancel scheduled work", () => {
  const clarity = harness("clarity-provider");
  const google = harness("google-analytics");
  console.log(
    `Initial Clarity imports=${clarity.counts().imports}, inits=${
      clarity.counts().initialized
    }; GA renders scripts=${google.result !== null}`,
  );
  assert.deepEqual(clarity.counts(), { imports: 0, initialized: 0 });
  assert.equal(google.result, null);
  assert.equal(clarity.callbacks.size, 1);
  assert.equal(google.callbacks.size, 1);
  clarity.cleanup();
  google.cleanup();
  assert.equal(clarity.callbacks.size, 0);
  assert.equal(google.callbacks.size, 0);
});
test("unconfigured analytics schedule no work", () => {
  for (const name of ["clarity-provider", "google-analytics"]) {
    const h = harness(name, false);
    assert.equal(h.result, null);
    assert.equal(h.callbacks.size, 0);
    assert.deepEqual(h.counts(), { imports: 0, initialized: 0 });
  }
});

test("Clarity starts once after idle and ignores late imports after cleanup", async () => {
  const h = harness("clarity-provider");
  h.idle();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.deepEqual(h.counts(), { imports: 1, initialized: 1 });
  const cancelled = harness("clarity-provider");
  cancelled.idle();
  cancelled.cleanup();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.deepEqual(cancelled.counts(), { imports: 1, initialized: 0 });
});

test("Google Analytics scripts appear only after idle", () => {
  const h = harness("google-analytics");
  assert.equal(h.result, null);
  h.idle();
  const result = h.rerender();
  assert.ok(result);
  assert.equal(result.props.children.length, 2);
});
