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
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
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
test("assistant citations link only to matching meeting, kind and chunk, outside code and links", () => {
  const tag = "[meeting:67 kind:transcript chunk:104]";
  const text = (value) => ({ type: "text", value });
  const tree = { type: "root", children: [
    text(`A ${tag} B ${tag} [meeting:68 kind:summary chunk:0] [meeting:67 kind:summary chunk:9]`),
    ...["code", "a"].map(tagName => ({type:"element", tagName, children:[text(tag)]})),
  ] };
  mod.exports.citationPlugin([
    {meeting_id:67, kind:"summary", chunk_index:104},
    {meeting_id:67, kind:"transcript", chunk_index:104},
    {meeting_id:68, kind:"summary", chunk_index:0},
  ], 67)()(tree);
  const chips = tree.children.filter(node => node.tagName === "span");
  assert.deepEqual(chips.map(node => node.properties.dataCitation), [1, 1]);
  assert.equal(tree.children.filter(node => node.type === "text").map(n=>n.value).join("").trim(), "A  B");
  for (const node of tree.children.slice(-2)) assert.equal(node.children[0].value, tag);
});
test("source preview removes internal provenance without losing words", () => {
  assert.equal(mod.exports.sourcePreview("One [source=spoken:123-124 time=01:11:08-01:11:18] ### Two **words** [source=spoken:88-90]"), "One Two words");
});
