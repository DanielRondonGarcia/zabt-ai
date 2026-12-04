// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025-2026 Afeef Janjua

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { AxiosError } = require("axios");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const ts = require("typescript");

const source = fs.readFileSync(path.resolve(__dirname, "../app/components/ai-chat-failure.tsx"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
const context = { exports: {}, require };
vm.runInNewContext(outputText, context);
const { AIChatFailureNotice, describeAIChatFailure } = context.exports;

const quotaCode = "weekly_usage_limit_exhausted";
const responseError = (status, code) => new AxiosError("request failed", undefined, undefined, undefined, {
  status,
  data: { detail: "upstream-private-detail", code },
});

test("weekly quota exhaustion renders an amber warning with its own text", () => {
  const failure = describeAIChatFailure(responseError(503, quotaCode));
  const html = renderToStaticMarkup(createElement(AIChatFailureNotice, { failure }));

  assert.equal(failure.tone, "warning");
  assert.match(html, /role="alert"/);
  assert.match(html, /border-amber-200/);
  assert.match(html, /dark:text-amber-200/);
  assert.match(html, /weekly usage limit has been reached/);
  assert.doesNotMatch(html, /text-primary|upstream-private-detail/);
});

test("other failures keep their existing error color and message", () => {
  const scenarios = [
    [responseError(503), "Zabt is temporarily unavailable. Please wait a moment and try again."],
    [responseError(429, quotaCode), "Zabt could not answer that question right now. Please try again."],
  ];

  for (const [error, message] of scenarios) {
    const failure = describeAIChatFailure(error);
    const html = renderToStaticMarkup(createElement(AIChatFailureNotice, { failure }));
    assert.equal(failure.tone, "error");
    assert.equal(failure.message, message);
    assert.match(html, /text-primary/);
    assert.doesNotMatch(html, /amber-|upstream-private-detail/);
  }
});
