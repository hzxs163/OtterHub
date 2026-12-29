import { TransferRecord, TRANSFER_HISTORY_LIMIT } from "@shared/types";
import type { KVNamespace } from "../types/hono";

const HISTORY_KEY = "oh_transfer_history";

/**
 * 传输历史（上传/下载/删除）存储于单个 KV 条目，
 * 读取只需 1 次 subrequest，写入为读-改-写（尽力而为，
 * 个人自用场景下偶发并发写丢失可接受）。
 */

type KVLike = {
  get(key: string): Promise<any>;
  put(key: string, value: any, options?: any): Promise<void>;
};

function createId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function recordTransfer(
  kv: KVNamespace | KVLike,
  record: Omit<TransferRecord, "id" | "createdAt"> & {
    createdAt?: number;
  }
): Promise<void> {
  try {
    const raw = await kv.get(HISTORY_KEY);
    const list: TransferRecord[] = raw ? JSON.parse(raw) : [];

    list.unshift({
      ...record,
      id: createId(),
      createdAt: record.createdAt ?? Date.now(),
    });

    // 超出上限时截断，避免 KV 条目无限增长
    while (list.length > TRANSFER_HISTORY_LIMIT) {
      list.pop();
    }

    await kv.put(HISTORY_KEY, JSON.stringify(list));
  } catch (error) {
    console.warn("[transfer-history] record failed:", error);
  }
}

export async function getTransferHistory(
  kv: KVNamespace | KVLike,
  limit = 100
): Promise<TransferRecord[]> {
  const raw = await kv.get(HISTORY_KEY);
  if (!raw) return [];
  try {
    const list: TransferRecord[] = JSON.parse(raw);
    return list.slice(0, Math.max(limit, 1));
  } catch {
    return [];
  }
}

export async function clearTransferHistory(
  kv: KVNamespace | KVLike
): Promise<void> {
  await kv.put(HISTORY_KEY, JSON.stringify([]));
}
