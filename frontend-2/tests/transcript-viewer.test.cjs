// SPDX-License-Identifier: AGPL-3.0-only
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

function viewer(segment, time) {
  const seeks = [], scrolls = [], effects = [];
  const state = { currentTime: time, setSeekRequest: value => seeks.push(value) };
  const panel = {
    clientHeight: 300, scrollHeight: 1200, scrollTop: 100,
    getBoundingClientRect: () => ({ top: 100, bottom: 400 }),
    scrollTo: options => scrolls.push(options.top),
  };
  const row = {
    closest: selector => selector === "[data-transcript-scroll]" ? panel : null,
    querySelector: () => ({
      getBoundingClientRect: () => ({ top: 540, bottom: 560, height: 20 }),
    }),
    getBoundingClientRect: () => ({ top: 120, bottom: 650, height: 530 }),
  };
  const mocks = {
    react: {
      memo: fn => fn, useMemo: fn => fn(), useRef: () => ({ current: row }),
      useEffect: fn => effects.push(fn),
    },
    "@/app/lib/use-transcript-store": {
      useTranscriptStore: (select = s => s) => select(state),
    },
  };
  const { outputText } = ts.transpileModule(
    fs.readFileSync(path.resolve(__dirname, "../app/components/transcript-viewer.tsx"), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } },
  );
  const exports = {};
  new Function("exports", "require", outputText)(exports, id => mocks[id] ?? require(id));
  const buttons = [];
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node?.props) return;
    if (typeof node.type === "function") return visit(node.type(node.props));
    if (node.type === "button") buttons.push(node.props);
    visit(node.props.children);
  }
  visit(exports.TranscriptViewer({ segments: [segment] }));
  effects.forEach(run => run());
  return { buttons, seeks, scrolls };
}

const segment = { text: "hola mundo", start: 60, end: 70, speaker: "SPEAKER_00",
  words: [{ word: "hola", start: 60, end: 61 }, { word: "mundo", start: 66.25, end: 69 }] };

test("playback follows a word outside the transcript viewport even in a tall row", () => {
  const active = viewer(segment, 67);
  assert.deepEqual(active.scrolls, [400]);
  assert.deepEqual(viewer(segment, 71).scrolls, []);
  active.buttons.find(b => b.children === "mundo").onClick();
  active.buttons[0].onClick();
  assert.deepEqual(active.seeks, [66.25, 60]);
});

test("words without individual timing use a labeled estimate within the segment", () => {
  const { buttons, seeks } = viewer({ ...segment, words: [] }, 62);
  const word = buttons.find(b => b.children === "mundo");
  assert.match(word["aria-label"], /approximate/i);
  word.onClick();
  assert.deepEqual(seeks, [65]);
});
