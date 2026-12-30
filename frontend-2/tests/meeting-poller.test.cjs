// SPDX-License-Identifier: AGPL-3.0-only
﻿const test = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const file = path.resolve(__dirname, "../app/lib/meeting-poller.ts");
function load() {
  const mod = new Module(file, module);
  mod.filename = file;
  mod._compile(
    ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText,
    file,
  );
  return mod.exports;
}
function clock() {
  let now = 0,
    next = 0;
  const timers = new Map();
  return {
    timers,
    created: () => next,
    now: () => now,
    set: (fn, ms) => {
      const id = ++next;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (id) => timers.delete(id),
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const e = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!e) break;
        now = e[1].at;
        timers.delete(e[0]);
        e[1].fn();
        for (let i = 0; i < 8; i++) await Promise.resolve();
      }
      now = end;
      for (let i = 0; i < 8; i++) await Promise.resolve();
    },
  };
}
function setup(latency = 7000) {
  const c = clock(),
    seen = [],
    starts = [];
  let pending = 0,
    peak = 0,
    calls = 0;
  const responses = [];
  const p = load().createMeetingPoller({
    now: c.now,
    setTimer: c.set,
    clearTimer: c.clear,
    request: () => {
      calls++;
      starts.push(c.now());
      peak = Math.max(peak, ++pending);
      return new Promise((resolve, reject) =>
        c.set(() => {
          pending--;
          const x = responses.shift() ?? { active: true };
          if (x instanceof Error) reject(x);
          else resolve(x);
        }, latency),
      );
    },
    onMeeting: (x) => {
      seen.push(x);
      return x.active;
    },
  });
  return { c, p, seen, starts, responses, stats: () => ({ calls, peak }) };
}
test("slow polling does not overlap and repeated starts do not add timers", async () => {
  const h = setup();
  h.p.start();
  h.p.start();
  await h.c.advance(24000);
  console.log("detail slow metrics", { ...h.stats(), timersCreated: h.c.created() });
  assert.deepEqual(h.stats(), { calls: 3, peak: 1 });
  h.p.stop();
});
test("restart waits for old in-flight request and ignores its result", async () => {
  const h = setup();
  h.responses.push({ active: false }, { active: true });
  h.p.start();
  await h.c.advance(3000);
  h.p.stop();
  h.p.start();
  await h.c.advance(17000);
  assert.equal(h.stats().peak, 1);
  assert.deepEqual(h.seen, [{ active: true }]);
  h.p.stop();
});
test("terminal results and stopped pending responses never continue", async () => {
  let h = setup(0);
  h.responses.push({ active: false });
  h.p.start();
  await h.c.advance(30000);
  assert.equal(h.stats().calls, 1);
  h = setup();
  h.p.start();
  await h.c.advance(3000);
  h.p.stop();
  await h.c.advance(20000);
  assert.deepEqual(h.seen, []);
});
test("uses 3s polling then 10s after 30s", async () => {
  const h = setup(0);
  h.p.start();
  await h.c.advance(50000);
  assert.deepEqual(
    h.starts,
    [3000, 6000, 9000, 12000, 15000, 18000, 21000, 24000, 27000, 30000, 40000, 50000],
  );
  h.p.stop();
});
test("retries transient failures with capped attempts and stops on client error", async () => {
  const h = setup(0);
  h.responses.push(...Array.from({ length: 4 }, () => new Error("offline")));
  h.p.start();
  await h.c.advance(100000);
  assert.deepEqual(h.starts, [3000, 9000, 21000, 45000]);
  const j = setup(0);
  const e = new Error("denied");
  e.response = { status: 403 };
  j.responses.push(e);
  j.p.start();
  await j.c.advance(100000);
  assert.equal(j.stats().calls, 1);
});
