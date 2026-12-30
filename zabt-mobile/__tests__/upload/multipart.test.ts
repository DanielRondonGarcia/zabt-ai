// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025-2026 Afeef Janjua
const mockStore = new Map<string, string>();

jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockStore.set(k, v);
    }),
    removeItem: jest.fn(async (k: string) => {
      mockStore.delete(k);
    }),
    clear: jest.fn(async () => {
      mockStore.clear();
    }),
  },
}));

import { runMultipartUpload, type MultipartApi } from "../../lib/upload/multipart";

function makeApi(overrides: Partial<MultipartApi> = {}): jest.Mocked<MultipartApi> {
  return {
    initiate: jest.fn(),
    putPart: jest.fn(),
    complete: jest.fn(),
    refreshPartUrl: jest.fn(),
    ...overrides,
  } as jest.Mocked<MultipartApi>;
}

describe("runMultipartUpload", () => {
  beforeEach(() => {
    mockStore.clear();
  });

  test("initiates, uploads parts, and completes", async () => {
    const api = makeApi();
    api.initiate.mockResolvedValue({
      upload_id: "u1",
      s3_key: "users/1/audio.m4a",
      part_urls: [
        { part_number: 1, url: "https://s3/part1" },
        { part_number: 2, url: "https://s3/part2" },
      ],
    });
    api.putPart.mockImplementation(async (url: string) => `etag-${url.slice(-1)}`);
    api.complete.mockResolvedValue({ s3_key: "users/1/audio.m4a" });

    const result = await runMultipartUpload({
      localUri: "file:///tmp/audio.m4a",
      totalSize: 10 * 1024 * 1024,
      chunkSize: 5 * 1024 * 1024,
      contentType: "audio/mp4",
      api,
      onProgress: () => {},
    });

    expect(api.initiate).toHaveBeenCalledWith({
      filename: "audio.m4a",
      content_type: "audio/mp4",
      total_parts: 2,
    });
    expect(api.putPart).toHaveBeenCalledTimes(2);
    expect(api.complete).toHaveBeenCalledWith({
      s3_key: "users/1/audio.m4a",
      upload_id: "u1",
      parts: [
        { part_number: 1, etag: "etag-1" },
        { part_number: 2, etag: "etag-2" },
      ],
    });
    expect(result.s3Key).toBe("users/1/audio.m4a");
  });

  test("retries failed parts with exponential backoff then throws", async () => {
    const api = makeApi();
    api.initiate.mockResolvedValue({
      upload_id: "u1",
      s3_key: "key",
      part_urls: [{ part_number: 1, url: "https://s3/p1" }],
    });
    api.putPart.mockRejectedValue(new Error("network"));
    api.refreshPartUrl.mockResolvedValue("https://s3/p1-new");

    await expect(
      runMultipartUpload({
        localUri: "file:///a.m4a",
        totalSize: 1000,
        chunkSize: 1000,
        contentType: "audio/mp4",
        api,
        onProgress: () => {},
        maxRetries: 3,
      })
    ).rejects.toThrow(/part 1 failed after 3 attempts/);

    expect(api.putPart).toHaveBeenCalledTimes(3);
    expect(api.complete).not.toHaveBeenCalled();
  });

  test("reports monotonic progress ending at 1.0", async () => {
    const api = makeApi();
    api.initiate.mockResolvedValue({
      upload_id: "u2",
      s3_key: "k",
      part_urls: [
        { part_number: 1, url: "https://s3/1" },
        { part_number: 2, url: "https://s3/2" },
        { part_number: 3, url: "https://s3/3" },
        { part_number: 4, url: "https://s3/4" },
      ],
    });
    api.putPart.mockResolvedValue("etag");
    api.complete.mockResolvedValue({ s3_key: "k" });

    const progress: number[] = [];
    await runMultipartUpload({
      localUri: "file:///a.m4a",
      totalSize: 4 * 1000,
      chunkSize: 1000,
      contentType: "audio/mp4",
      api,
      onProgress: (fraction) => progress.push(fraction),
    });

    expect(progress[progress.length - 1]).toBeCloseTo(1.0, 5);
    // progress is monotonic non-decreasing
    for (let i = 1; i < progress.length; i++) {
      expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]);
    }
  });

  test("resumes: skips parts already in the queue from a previous run", async () => {
    // Simulate prior run that completed part 1.
    mockStore.set(
      "@zabt/upload/u3",
      JSON.stringify({
        completed: [{ partNumber: 1, etag: "previously-done" }],
      })
    );

    const api = makeApi();
    api.initiate.mockResolvedValue({
      upload_id: "u3",
      s3_key: "k",
      part_urls: [
        { part_number: 1, url: "https://s3/1" },
        { part_number: 2, url: "https://s3/2" },
      ],
    });
    api.putPart.mockResolvedValue("etag-2");
    api.complete.mockResolvedValue({ s3_key: "k" });

    await runMultipartUpload({
      localUri: "file:///a.m4a",
      totalSize: 2000,
      chunkSize: 1000,
      contentType: "audio/mp4",
      api,
      onProgress: () => {},
    });

    // Only part 2 should be re-uploaded; part 1 resumed from queue
    expect(api.putPart).toHaveBeenCalledTimes(1);
    expect(api.complete).toHaveBeenCalledWith({
      s3_key: "k",
      upload_id: "u3",
      parts: [
        { part_number: 1, etag: "previously-done" },
        { part_number: 2, etag: "etag-2" },
      ],
    });
  });

  test("uses refreshPartUrl if no URL in the initial map", async () => {
    const api = makeApi();
    api.initiate.mockResolvedValue({
      upload_id: "u4",
      s3_key: "k",
      // Note: no URL for part 2 in initial response (simulating server behavior)
      part_urls: [{ part_number: 1, url: "https://s3/1" }],
    });
    api.putPart.mockResolvedValue("etag");
    api.refreshPartUrl.mockResolvedValue("https://s3/2-refreshed");
    api.complete.mockResolvedValue({ s3_key: "k" });

    await runMultipartUpload({
      localUri: "file:///a.m4a",
      totalSize: 2000,
      chunkSize: 1000,
      contentType: "audio/mp4",
      api,
      onProgress: () => {},
    });

    expect(api.refreshPartUrl).toHaveBeenCalledWith({
      s3_key: "k",
      upload_id: "u4",
      part_number: 2,
    });
  });
});

test("large uploads checkpoint in bounded batches", async () => {
  const storage = require("@react-native-async-storage/async-storage").default;
  storage.setItem.mockClear();
  mockStore.clear();
  const api = makeApi();
  api.initiate.mockResolvedValue({
    upload_id: "bench",
    s3_key: "key",
    part_urls: Array.from({ length: 1000 }, (_, i) => ({ part_number: i + 1, url: String(i + 1) })),
  });
  api.putPart.mockImplementation(async (url) => `etag-${url}`);
  api.complete.mockResolvedValue({ s3_key: "key" });
  const start = performance.now();
  await runMultipartUpload({
    localUri: "file:///a",
    totalSize: 1000,
    chunkSize: 1,
    contentType: "audio/mp4",
    api,
    onProgress: () => {},
  });
  const elapsed = performance.now() - start;
  console.log(
    `BENCH 1000 parts: ${storage.setItem.mock.calls.length} writes, ${elapsed.toFixed(2)} ms`,
  );
  expect(api.putPart).toHaveBeenCalledTimes(1000);
  expect(storage.setItem.mock.calls.length).toBeLessThanOrEqual(64);
});

test("flushes pending successes on failure and resumes without losing progress", async () => {
  mockStore.clear();
  const api = makeApi();
  api.initiate.mockResolvedValue({
    upload_id: "resume-large",
    s3_key: "key",
    part_urls: Array.from({ length: 70 }, (_, i) => ({ part_number: i + 1, url: String(i + 1) })),
  });
  api.putPart.mockImplementation(async (url) => {
    if (url === "20") throw new Error("offline");
    return `etag-${url}`;
  });
  const opts = {
    localUri: "file:///a",
    totalSize: 70,
    chunkSize: 1,
    contentType: "audio/mp4",
    api,
    onProgress: jest.fn(),
    maxRetries: 1,
  };
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await expect(runMultipartUpload(opts)).rejects.toThrow("part 20 failed");
    expect(JSON.parse(mockStore.get("@zabt/upload/resume-large")!).completed).toHaveLength(19);
    api.putPart.mockClear();
    api.putPart.mockImplementation(async (url) => `etag-${url}`);
    api.complete.mockImplementationOnce(async () => {
      expect(JSON.parse(mockStore.get("@zabt/upload/resume-large")!).completed).toHaveLength(70);
      throw new Error("complete failed");
    });
    await expect(runMultipartUpload(opts)).rejects.toThrow("complete failed");
    expect(opts.onProgress).toHaveBeenCalledWith(19 / 70);
    expect(api.putPart).toHaveBeenCalledTimes(51);
    expect(JSON.parse(mockStore.get("@zabt/upload/resume-large")!).completed).toHaveLength(70);
    api.putPart.mockClear();
    api.complete.mockResolvedValue({ s3_key: "key" });
    await runMultipartUpload(opts);
    expect(api.putPart).not.toHaveBeenCalled();
    expect(api.complete.mock.calls[1][0].parts).toHaveLength(70);
    expect(mockStore.has("@zabt/upload/resume-large")).toBe(false);
  } finally {
    warn.mockRestore();
  }
});
