import { TransferRecord, TRANSFER_HISTORY_LIMIT } from "@shared/types";
import type { KVNamespace } from "../types/hono";

/**
 * 传输历史（上传/下载/删除）存储于单个 KV 条目，读取只需 1 次 subrequest。
 *
 * 以往每条记录都「读整份数组 + 写回整份数组」：下载一次就是 1 get + 1 put，
 * 免费版 KV 每天只有 1000 次写，下载量大时很快耗尽，并发写还会互相覆盖。
 * 现在记录先在 isolate 内存里攒批，达到阈值或请求收尾（waitUntil）时
 * 合并成一次「读-合并-写」，并把同批内的新记录与旧数组按时间倒序合并。
 */

type KVLike = {
  get(key: string): Promise<any>;
  put(key: string, value: any, options?: any): Promise<void>;
  delete?(key: string): Promise<void>;
};

const HISTORY_KEY = "oh_transfer_history";
/** 攒够这么多条立刻落盘 */
const FLUSH_THRESHOLD = 20;
/** 没有更多请求时，等这么久把攒的记录写掉（由 waitUntil 保活） */
const FLUSH_DELAY_MS = 1500;

function createId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

let pending: TransferRecord[] = [];
let scheduled: Promise<void> | null = null;
let scheduledKv: KVLike | null = null;
// 串行化 flush：两次「读-合并-写」交错会互相覆盖
let flushChain: Promise<void> = Promise.resolve();

async function doFlush(kv: KVLike): Promise<void> {
  const batch = pending;
  pending = [];
  if (batch.length === 0) return;

  try {
    const raw = await kv.get(HISTORY_KEY);
    const list: TransferRecord[] = raw ? JSON.parse(raw) : [];
    const merged = [...batch, ...list].sort(
      (a, b) => b.createdAt - a.createdAt
    );
    if (merged.length > TRANSFER_HISTORY_LIMIT) {
      merged.length = TRANSFER_HISTORY_LIMIT;
    }
    await kv.put(HISTORY_KEY, JSON.stringify(merged));
  } catch (error) {
    // 写失败就把这批还回去，下次 flush 再试（避免直接丢）
    pending = [...batch, ...pending];
    console.warn("[transfer-history] flush failed:", error);
  }
}

function flushNow(kv: KVLike): Promise<void> {
  flushChain = flushChain.then(
    () => doFlush(kv),
    () => doFlush(kv)
  );
  return flushChain;
}

function scheduleFlush(kv: KVLike): Promise<void> {
  if (scheduled) return scheduled;
  scheduledKv = kv;
  scheduled = new Promise<void>((resolve) => {
    const timer = setTimeout(async () => {
      try {
        if (scheduledKv) await flushNow(scheduledKv);
      } finally {
        scheduled = null;
        scheduledKv = null;
        resolve();
      }
    }, FLUSH_DELAY_MS);
    (timer as any)?.unref?.();
  });
  return scheduled;
}

export async function recordTransfer(
  kv: KVNamespace | KVLike,
  record: Omit<TransferRecord, "id" | "createdAt"> & {
    createdAt?: number;
  },
  waitUntil?: (promise: Promise<any>) => void
): Promise<void> {
  try {
    pending.push({
      ...record,
      id: createId(),
      createdAt: record.createdAt ?? Date.now(),
    });

    if (pending.length >= FLUSH_THRESHOLD) {
      if (waitUntil) waitUntil(flushNow(kv));
      else await flushNow(kv);
      return;
    }

    if (waitUntil) {
      // 请求收尾时把攒的记录一起写掉，不阻塞响应
      waitUntil(scheduleFlush(kv));
    } else {
      await flushNow(kv);
    }
  } catch (error) {
    console.warn("[transfer-history] record failed:", error);
  }
}

export async function getTransferHistory(
  kv: KVNamespace | KVLike,
  limit = 100
): Promise<TransferRecord[]> {
  try {
    // 读之前先把内存里攒的写进去，保证刚发生的传输也能看到
    await flushNow(kv);

    const raw = await kv.get(HISTORY_KEY);
    if (!raw) return [];
    const list: TransferRecord[] = JSON.parse(raw);
    return list.slice(0, Math.max(limit, 1));
  } catch {
    return [];
  }
}

export async function clearTransferHistory(
  kv: KVNamespace | KVLike
): Promise<void> {
  pending = [];
  scheduled = null;
  scheduledKv = null;
  await kv.put(HISTORY_KEY, JSON.stringify([]));
}
