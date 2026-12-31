// SPDX-License-Identifier: AGPL-3.0-only
const test = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const file = path.resolve(__dirname, "../app/lib/meeting-collaboration.ts");
const mod = new Module(file, module);
mod.filename = file;
mod._compile(
  ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText,
  file,
);
const { meetingChatPayload, sourceSeekSeconds, createRequestGate } =
  mod.exports;
test("meeting chat is scoped without sending a group and retains conversation", () => {
  assert.deepEqual(meetingChatPayload(12, "Question", 5), {
    meeting_id: 12,
    message: "Question",
    conversation_id: 5,
  });
  assert.deepEqual(meetingChatPayload(12, "Next"), {
    meeting_id: 12,
    message: "Next",
  });
});
test("only finite nonnegative transcript timestamps from this meeting can seek", () => {
  assert.equal(
    sourceSeekSeconds(
      { meeting_id: 12, kind: "transcript", start_seconds: 0 },
      12,
    ),
    0,
  );
  assert.equal(
    sourceSeekSeconds(
      { meeting_id: 12, kind: "summary", start_seconds: 2 },
      12,
    ),
    null,
  );
  assert.equal(
    sourceSeekSeconds(
      { meeting_id: 13, kind: "transcript", start_seconds: 2 },
      12,
    ),
    null,
  );
  assert.equal(
    sourceSeekSeconds(
      { meeting_id: 12, kind: "transcript", start_seconds: -1 },
      12,
    ),
    null,
  );
  assert.equal(
    sourceSeekSeconds(
      { meeting_id: 12, kind: "transcript", start_seconds: NaN },
      12,
    ),
    null,
  );
});
test("request generations discard stale responses after selection or navigation", () => {
  const gate = createRequestGate();
  const first = gate.start();
  assert.equal(gate.isCurrent(first), true);
  const second = gate.start();
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), true);
  gate.invalidate();
  assert.equal(gate.isCurrent(second), false);
});
