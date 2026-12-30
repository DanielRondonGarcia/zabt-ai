const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const path = require("node:path");

// Exercise the exported provider with deterministic hooks, timers and API responses.
function harness(latency = 7000) {
  let now = 0,
    nextId = 1,
    index = 0,
    effects = [],
    scheduled = false;
  let requests = 0,
    inFlight = 0,
    maxInFlight = 0,
    timersCreated = 0;
  const timers = new Map(),
    hooks = [],
    captures = [],
    events = [],
    responses = [],
    requestTimes = [];
  const clock = {
    set(fn, delay, repeat) {
      const id = nextId++;
      timersCreated++;
      timers.set(id, { fn, at: now + delay, delay, repeat });
      return id;
    },
    clear(id) {
      timers.delete(id);
    },
    async advance(ms) {
      const end = now + ms;
      while (true) {
        let entry;
        for (const candidate of timers)
          if (candidate[1].at <= end && (!entry || candidate[1].at < entry[1].at)) entry = candidate;
        if (!entry) break;
        now = entry[1].at;
        const [id, timer] = entry;
        if (timer.repeat) timer.at += timer.delay;
        else timers.delete(id);
        timer.fn();
        await flush();
      }
      now = end;
      await flush();
    },
  };
  async function flush() {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  }
  function scheduleRender() {
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        render();
      });
    }
  }
  let provider, context;
  const React = {
    createContext() {
      return { Provider: Symbol("Provider") };
    },
    useContext() {},
    useRef(value) {
      const i = index++;
      return (hooks[i] ||= { current: value });
    },
    useReducer(reducer, initial) {
      const i = index++;
      if (!hooks[i]) hooks[i] = { state: initial };
      return [
        hooks[i].state,
        (action) => {
          hooks[i].state = reducer(hooks[i].state, action);
          scheduleRender();
        },
      ];
    },
    useCallback(fn) {
      index++;
      return fn;
    },
    useEffect(fn, deps) {
      const i = index++,
        old = hooks[i];
      if (!old || deps.some((v, n) => v !== old.deps[n]))
        effects.push(() => {
          old?.cleanup?.();
          hooks[i] = { deps, fn, cleanup: fn() };
        });
    },
  };
  const file = path.resolve(__dirname, "../app/contexts/processing-queue-context.tsx");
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
  const originalLoad = Module._load;
  Module._load = function (name, parent, main) {
    if (name === "react") return React;
    if (name === "react/jsx-runtime")
      return {
        jsx: (_type, props) => {
          context = props.value;
          return null;
        },
      };
    if (name === "posthog-js/react")
      return { usePostHog: () => ({ capture: (...args) => captures.push(args) }) };
    if (name === "@/app/lib/stage-utils") return { getUserStage: (meeting) => meeting.stage };
    if (name === "@/app/lib/api")
      return {
        getMeeting: () => {
          requestTimes.push(now);
          requests++;
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          return new Promise((resolve, reject) =>
            clock.set(
              () => {
                inFlight--;
                const result = responses.shift() || { stage: "processing" };
                if (result instanceof Error) reject(result);
                else resolve(result);
              },
              latency,
              false,
            ),
          );
        },
      };
    return originalLoad.call(this, name, parent, main);
  };
  const globals = {
    setTimeout: global.setTimeout,
    clearTimeout: global.clearTimeout,
    setInterval: global.setInterval,
    clearInterval: global.clearInterval,
    window: global.window,
    Event: global.Event,
    crypto: global.crypto,
    dateNow: Date.now,
  };
  global.setTimeout = (fn, delay) => clock.set(fn, delay, false);
  global.clearTimeout = (id) => clock.clear(id);
  global.setInterval = (fn, delay) => clock.set(fn, delay, true);
  global.clearInterval = (id) => clock.clear(id);
  global.window = { dispatchEvent: (e) => events.push(e.type) };
  global.Event = class {
    constructor(type) {
      this.type = type;
    }
  };
  Date.now = () => now;
  try {
    mod._compile(compiled, file);
    provider = mod.exports.ProcessingQueueProvider;
  } finally {
    Module._load = originalLoad;
  }
  function render() {
    index = 0;
    effects = [];
    provider({ children: null });
    for (const effect of effects) effect();
  }
  render();
  return {
    clock,
    flush,
    responses,
    captures,
    events,
    requestTimes,
    get context() {
      return context;
    },
    metrics: () => ({ requests, maxInFlight, timersCreated }),
    replayEffects() {
      for (const h of hooks) h?.cleanup?.();
      for (const h of hooks) if (h?.fn) h.cleanup = h.fn();
    },
    unmount() {
      for (const h of hooks) h?.cleanup?.();
    },
    restore() {
      Object.assign(global, {
        setTimeout: globals.setTimeout,
        clearTimeout: globals.clearTimeout,
        setInterval: globals.setInterval,
        clearInterval: globals.clearInterval,
        window: globals.window,
        Event: globals.Event,
      });
      Date.now = globals.dateNow;
    },
  };
}

test("failed and cancelled meetings stop polling with prior terminal behavior", async () => {
  for (const stage of ["failed", "cancelled"]) {
    const h = harness(0);
    try {
      h.responses.push({ stage, sub_status: "reason" });
      h.context.addItem(1, "one", "upload");
      await h.flush();
      await h.clock.advance(15000);
      assert.equal(h.context.items[0].status, stage);
      assert.equal(h.metrics().requests, 1);
      assert.equal(
        h.captures.filter(([name]) => name === "processing_queue_item_failed").length,
        stage === "failed" ? 1 : 0,
      );
      if (stage === "failed") assert.equal(h.context.items[0].errorMessage, "reason");
    } finally {
      h.unmount();
      h.restore();
    }
  }
});
