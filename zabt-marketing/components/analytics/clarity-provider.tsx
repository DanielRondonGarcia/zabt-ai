// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025-2026 Afeef Janjua
"use client";

import { useEffect } from "react";

const CLARITY_PROJECT_ID = process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID;
let initialized = false;

export function ClarityProvider() {
  useEffect(() => {
    if (!CLARITY_PROJECT_ID || initialized) return;
    const projectId = CLARITY_PROJECT_ID;
    let active = true;
    const start = () => {
      void import("@microsoft/clarity").then(({ default: Clarity }) => {
        if (active && !initialized) {
          Clarity.init(projectId);
          initialized = true;
        }
      }).catch(() => { /* Analytics is optional. */ });
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(start, { timeout: 5000 });
      return () => { active = false; window.cancelIdleCallback(id); };
    }
    const id = window.setTimeout(start, 1000);
    return () => { active = false; window.clearTimeout(id); };
  }, []);

  return null;
}
