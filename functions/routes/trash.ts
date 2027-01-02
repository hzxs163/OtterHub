import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";

import { FileMetadata, FileType, trashPrefix } from "@shared/types";
import { DBAdapterFactory } from "@utils/db-adapter";
import { deleteCache, deleteFileCache } from "@utils/cache";
import {
  addToIndex,
  removeFromIndex,
  removeManyFromIndex,
  readIndex,
} from "@utils/webdav-index";
import { broadcastFilesChanged } from "@utils/sse";
import { extractKeyFromTrash } from "@utils/db-adapter/shared-utils";
import { getCoverKeyFromThumbUrl } from "@utils/file";
import type { Env } from "../types/hono";
import { authMiddleware } from "../middleware/auth";
import { fail, ok } from "@utils/response";

export const trashRoutes = new Hono<{ Bindings: Env }>();

// 所有回收站接口都需要认证
trashRoutes.use("*", authMiddleware);

// 获取回收站文件内容
trashRoutes.get("/:key", async (c) => {
  const trashKey = c.req.param("key");
  try {
    const db = DBAdapterFactory.getAdapter(c.env);
    return await db.get(trashKey, c.req.raw);
  } catch (error: any) {
    console.error("Fetch trash file error:", error);
    return fail(c, `Failed to fetch trash file: ${error.message}`, 500);
  }
});

// 移入回收站
trashRoutes.post("/:key/move", async (c) => {
  const key = c.req.param("key");
  try {
    const db = DBAdapterFactory.getAdapter(c.env);
    await db.moveToTrash(key);
    await removeFromIndex(c.env.oh_file_url, key);

    // 回收站条目也纳入索引，便于回收站视图直接显示文件名
    const trashKey = `${trashPrefix}${key}`;
    const { metadata } =
      await c.env.oh_file_url.getWithMetadata<FileMetadata>(trashKey);
    if (metadata) {
      await addToIndex(c.env.oh_file_url, trashKey, metadata);

      // 内嵌封面一并移入回收站
      const coverKey = getCoverKeyFromThumbUrl(metadata.thumbUrl);
      if (coverKey) {
        await db.moveToTrash(coverKey).catch(() => {});
        await removeFromIndex(c.env.oh_file_url, coverKey).catch(() => {});
      }
    }

    // 删除缓存
    const url = new URL(c.req.url);
    await deleteCache(c.req.raw);
    await deleteFileCache(url.origin, key);
    broadcastFilesChanged(undefined, "trash");

    return ok(c, key, "File moved to trash");
  } catch (error: any) {
    console.error("Move to trash error:", error);
    return fail(c, `Failed to move file to trash: ${error.message}`, 500);
  }
});

// 清空回收站（含未加载到前端的条目）：按索引条目逐个硬删除
//
// 免费版单次请求最多 50 个 subrequest：每个条目要 kv.get + kv.delete + 分片数个
// Telegram deleteMessage。条目多时一次删完会中途挂，所以按预算分批处理，
// 返回 nextCursor 让前端接着调，直到 done。
// 单个大文件分片多（最多 50 片）时本次只删一部分，剩余分片写回 KV，
// 下一批从同一个 key 继续。
/** 单次请求可用的 subrequest 总预算（免费版硬上限 50，留 10 余量给重试与边界） */
const EMPTY_TRASH_BUDGET = 40;
/** 固定开销：读索引 1 + kv.list ≥1 + 批量写索引（读 1 + 写 2 + 回读 1）= 6 */
const EMPTY_TRASH_FIXED_COST = 6;
/** 每个条目除分片外固定要 2 次 KV（getWithMetadata + delete） */
const ENTRY_FIXED_COST = 2;

/**
 * 游标语义（按 key 升序推进，不用数字偏移量：每批都会删条目，偏移量会漂）：
 *   "<key>"  → 从 key 本身开始（上次删到一半的文件继续删）
 *   "!<key>" → 从 key 之后开始（key 已处理完或删除失败，不再回头）
 */
function parseCursor(cursor: string): { afterKey: string; inclusive: boolean } {
  if (cursor.startsWith("!")) {
    return { afterKey: cursor.slice(1), inclusive: false };
  }
  return { afterKey: cursor, inclusive: true };
}

trashRoutes.post(
  "/empty",
  zValidator(
    "query",
    z.object({
      cursor: z.string().optional(),
    })
  ),
  async (c) => {
    const kv = c.env.oh_file_url;
    const db = DBAdapterFactory.getAdapter(c.env);
    const { afterKey, inclusive } = parseCursor(
      c.req.valid("query").cursor || ""
    );
    const inRange = (key: string) =>
      inclusive ? key >= afterKey : key > afterKey;

    try {
      // 索引条目 + 扫一遍 KV 兜底漏网条目（索引漂移时）
      const entriesBody = await readIndex(kv, FileType.Trash);
      const candidates = new Map<string, { chunkInfo?: { total?: number } }>();
      for (const e of entriesBody) {
        if (inRange(e.key)) candidates.set(e.key, e);
      }

      let listCursor: string | undefined;
      do {
        const res: any = await kv.list({
          prefix: trashPrefix,
          cursor: listCursor,
        });
        for (const k of res.keys) {
          if (inRange(k.name) && !candidates.has(k.name)) {
            candidates.set(k.name, {});
          }
        }
        listCursor = res.list_complete ? undefined : res.cursor;
      } while (listCursor);

      const ordered = [...candidates.keys()].sort();
      let budget = EMPTY_TRASH_BUDGET - EMPTY_TRASH_FIXED_COST;
      let deleted = 0;
      const failed: string[] = [];
      const deletedKeys: string[] = [];
      // 游标：null=删完了；"!key"=key 已处理完，从其后继续；裸 key=删到一半，下次从它本身继续
      let nextCursor: string | null = null;

      for (let i = 0; i < ordered.length; i++) {
        const key = ordered[i];
        // 每个文件至少需要 ENTRY_FIXED_COST + 1；预算不够就留给下一批，至少处理一个
        if (budget < ENTRY_FIXED_COST + 1) {
          nextCursor = i === 0 ? key : `!${ordered[i - 1]}`;
          break;
        }
        // 索引里没有 chunkInfo 的漏网条目按 1 片估，但如果删完发现还有剩余分片，
        // 只要预算还够就在同一批里继续删同一个 key，不要拖成每轮一片
        let budgetForFile = budget;
        let pendingLeft = 0;

        try {
          for (;;) {
            const estTotal = Math.max(
              1,
              candidates.get(key)?.chunkInfo?.total ?? pendingLeft
            );
            const chunkBudget = Math.max(1, budgetForFile - ENTRY_FIXED_COST);
            const maxChunks = Math.min(estTotal, chunkBudget);
            budgetForFile -= ENTRY_FIXED_COST + maxChunks;

            const res = await db.delete(key, { maxChunks });
            if (!res.pendingChunks) {
              if (res.isDeleted) {
                deletedKeys.push(key);
                deleted++;
              } else {
                failed.push(key);
              }
              pendingLeft = 0;
              break;
            }
            // 分片没删完：预算够就继续删同一文件，不够就留给下一批
            pendingLeft = res.pendingChunks;
            if (budgetForFile < ENTRY_FIXED_COST + 1) break;
          }
        } catch (e) {
          console.error("[trash/empty] delete failed:", key, e);
          failed.push(key);
          pendingLeft = 0;
        }

        budget = budgetForFile;

        if (pendingLeft > 0) {
          // 分片没删完：下一批从同一个 key 继续
          nextCursor = key;
          break;
        }

        // 预算用尽且后面还有条目：下一批越过这个 key
        if (budget < ENTRY_FIXED_COST + 1 && i + 1 < ordered.length) {
          nextCursor = `!${key}`;
          break;
        }
      }

      if (deletedKeys.length > 0) {
        await removeManyFromIndex(kv, deletedKeys);
      }

      broadcastFilesChanged(
        FileType.Trash,
        nextCursor ? "empty-progress" : "empty"
      );

      return ok(
        c,
        { deleted, failed, nextCursor },
        nextCursor ? "Trash emptied in progress" : "Trash emptied"
      );
    } catch (error: any) {
      console.error("Empty trash error:", error);
      return fail(c, `Failed to empty trash: ${error.message}`, 500);
    }
  }
);

// 从回收站还原
trashRoutes.post("/:key/restore", async (c) => {
  const trashKey = c.req.param("key");
  try {
    const db = DBAdapterFactory.getAdapter(c.env);
    await db.restoreFromTrash(trashKey);

    const realKey = extractKeyFromTrash(trashKey);
    const { metadata } =
      await c.env.oh_file_url.getWithMetadata<FileMetadata>(realKey);
    if (metadata) {
      await addToIndex(c.env.oh_file_url, realKey, metadata);

      // 内嵌封面一并还原
      const coverKey = getCoverKeyFromThumbUrl(metadata.thumbUrl);
      if (coverKey) {
        const coverTrashKey = `${trashPrefix}${coverKey}`;
        await db.restoreFromTrash(coverTrashKey).catch(() => {});
        const { metadata: coverMeta } =
          await c.env.oh_file_url.getWithMetadata<FileMetadata>(coverKey);
        if (coverMeta) {
          await addToIndex(c.env.oh_file_url, coverKey, coverMeta);
        }
        await removeFromIndex(c.env.oh_file_url, coverTrashKey).catch(() => {});
      }
    }
    await removeFromIndex(c.env.oh_file_url, trashKey);
    broadcastFilesChanged(undefined, "restore");

    return ok(c, trashKey, "File restored successfully");
  } catch (error: any) {
    console.error("Restore file error:", error);
    return fail(c, `Failed to restore file: ${error.message}`, 500);
  }
});
