import { client } from "./client";
import { unwrap } from "./config";
import type { TransferRecord } from "@shared/types";

/**
 * 获取传输历史（上传/下载/删除）
 */
export async function getTransferHistory(
  limit?: number
): Promise<TransferRecord[]> {
  return unwrap<TransferRecord[]>(
    client.transfer.history.$get({
      query: limit ? { limit: String(limit) } : {},
    })
  );
}

/**
 * 清空传输历史
 */
export async function clearTransferHistory(): Promise<boolean> {
  const res = await client.transfer.history.$delete();
  if (!res.ok) return false;
  const data = await res.json();
  return data.success;
}
