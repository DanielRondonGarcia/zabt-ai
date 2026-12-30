// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025-2026 Afeef Janjua
import AsyncStorage from "@react-native-async-storage/async-storage";

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

interface QueueState {
  completed: CompletedPart[];
}

/**
 * Per-upload persisted retry state. Survives app restarts so a resumed upload
 * can skip parts that already completed. Keyed by the S3 uploadId so each
 * multipart session gets isolated state.
 */
export class RetryQueue {
  private state: QueueState = { completed: [] };
  private readonly storageKey: string;
  private completedNumbers = new Set<number>();
  private dirtyCount = 0;

  constructor(uploadId: string, private readonly checkpointInterval = 1) {
    this.storageKey = `@zabt/upload/${uploadId}`;
  }

  async load(): Promise<void> {
    const raw = await AsyncStorage.getItem(this.storageKey);
    if (raw) {
      try {
        this.state = JSON.parse(raw) as QueueState;
      } catch {
        this.state = { completed: [] };
      }
    }
    this.state.completed.sort((a, b) => a.partNumber - b.partNumber);
    this.completedNumbers = new Set(this.state.completed.map((part) => part.partNumber));
    this.dirtyCount = 0;
  }

  async recordSuccess(partNumber: number, etag: string): Promise<void> {
    if (this.completedNumbers.has(partNumber)) return;
    const completed = this.state.completed;
    const part = { partNumber, etag };
    if (!completed.length || completed[completed.length - 1].partNumber < partNumber) {
      completed.push(part);
    } else {
      let low = 0;
      let high = completed.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (completed[mid].partNumber < partNumber) low = mid + 1;
        else high = mid;
      }
      completed.splice(low, 0, part);
    }
    this.completedNumbers.add(partNumber);
    this.dirtyCount++;
    if (this.dirtyCount >= this.checkpointInterval) await this.flush();
  }

  async flush(): Promise<void> {
    if (!this.dirtyCount) return;
    await AsyncStorage.setItem(this.storageKey, JSON.stringify(this.state));
    this.dirtyCount = 0;
  }

  shouldAttempt(partNumber: number): boolean {
    return !this.completedNumbers.has(partNumber);
  }

  getCompletedParts(): CompletedPart[] {
    return [...this.state.completed];
  }

  async clear(): Promise<void> {
    this.state = { completed: [] };
    this.completedNumbers.clear();
    this.dirtyCount = 0;
    await AsyncStorage.removeItem(this.storageKey);
  }
}
