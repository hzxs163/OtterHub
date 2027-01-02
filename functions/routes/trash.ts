import { Hono } from "hono";

import { FileMetadata, FileType, trashPrefix } from "@shared/types";
import { DBAdapterFactory } from "@utils/db-adapter";
import { deleteCache, deleteFileCache } from "@utils/cache";
import { addToIndex, removeFromIndex, readIndex } from "@utils/webdav-index";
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
trashRoutes.post("/empty", async (c) => {
  const kv = c.env.oh_file_url;
  const db = DBAdapterFactory.getAdapter(c.env);
  try {
    const entries = await readIndex(kv, FileType.Trash);
    let deleted = 0;
    const failed: string[] = [];

    for (const entry of entries) {
      try {
        const { isDeleted } = await db.delete(entry.key);
        if (isDeleted) {
          await removeFromIndex(kv, entry.key);
          deleted++;
        } else {
          failed.push(entry.key);
        }
      } catch (e) {
        console.error("[trash/empty] delete failed:", entry.key, e);
        failed.push(entry.key);
      }
    }

    // 再扫一遍 KV，兜底清理漏网的回收站条目（索引漂移时）
    let cursor: string | undefined;
    do {
      const res: any = await kv.list({ prefix: trashPrefix, cursor });
      for (const k of res.keys) {
        if (entries.some((e: any) => e.key === k.name)) continue;
        try {
          const { isDeleted } = await db.delete(k.name);
          if (isDeleted) {
            await removeFromIndex(kv, k.name);
            deleted++;
          } else {
            failed.push(k.name);
          }
        } catch (e) {
          console.error("[trash/empty] sweep delete failed:", k.name, e);
          failed.push(k.name);
        }
      }
      cursor = res.list_complete ? undefined : res.cursor;
    } while (cursor);

    broadcastFilesChanged(FileType.Trash, "empty");
    return ok(c, { deleted, failed }, "Trash emptied");
  } catch (error: any) {
    console.error("Empty trash error:", error);
    return fail(c, `Failed to empty trash: ${error.message}`, 500);
  }
});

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
