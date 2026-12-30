// SPDX-License-Identifier: AGPL-3.0-only
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

function feed() {
  let query = "";
  const timers = new Map(), effects = [], requests = [];
  const mocks = {
    react: {
      useState: initial => initial === "" ? [query, value => { query = value; }] : [initial, () => {}],
      useRef: () => ({ current: null }),
      useEffect: fn => effects.push(fn),
    },
    "@/app/lib/api": { getMeetings: async (...args) => { requests.push(args); return []; } },
    "@/app/lib/stage-utils": { isActiveMeeting: () => false },
  };
  const { outputText } = ts.transpileModule(
    fs.readFileSync(path.resolve(__dirname, "../app/components/meeting-feed.tsx"), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } },
  );
  const exports = {};
  const clock = {
    addEventListener() {}, removeEventListener() {},
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  };
  new Function("exports", "require", "window", "setTimeout", "clearTimeout", outputText)(
    exports, id => mocks[id] ?? (id === "react/jsx-runtime" ? require(id) : {}),
    clock, clock.setTimeout, clock.clearTimeout,
  );
  function render() {
    let input, list;
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (node.type === "input") input = node.props;
      if (typeof node.type === "function" && "query" in node.props) list = node;
      visit(node.props.children);
    }
    visit(exports.MeetingFeed());
    assert.ok(input, "search input is present independently of the AI bar");
    list.type(list.props);
    const cleanups = effects.splice(0).map(fn => fn());
    return { input, dispose: () => cleanups.forEach(fn => fn?.()) };
  }
  return { requests, timers, render };
}

test("search cancels stale requests and Escape restores the unfiltered feed", () => {
  const { requests, timers, render } = feed();
  const home = render();
  assert.equal(requests.length, 1);
  home.input.onChange({ target: { value: "  seguridad SOAP " } });
  home.dispose();
  const results = render();
  assert.equal(requests.length, 1);
  assert.equal(timers.size, 1);
  timers.keys().next().value();
  const [skip, , , options] = requests[1];
  assert.equal(skip, 0);
  assert.equal(options.q, "seguridad SOAP");
  results.input.onKeyDown({ key: "Escape" });
  results.dispose();
  assert.equal(options.signal.aborted, true);
  assert.equal(render().input.value, "");
  assert.equal(requests[2][3].q, "");
});
