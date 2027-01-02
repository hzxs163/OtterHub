import { Hono } from "hono";
import { FileMetadata } from "@shared/types";
import { authMiddleware } from "../../middleware/auth";
import { DBAdapterFactory } from "@utils/db-adapter";
import { deleteCache, deleteFileCache } from "@utils/cache";
import { removeFromIndex, addToIndex } from "@utils/webdav-index";
import { getCoverKeyFromThumbUrl } from "@utils/file";
import { recordTransfer } from "@utils/transfer-history";
import { broadcastFilesChanged } from "@utils/sse";
import { TransferStatus, TransferType } from "@shared/types";
import type { Env } from "../../types/hono";
import { fail, ok } from "@utils/response";

export const actionRoutes = new Hono<{ Bindings: Env }>();

// 点赞/取消点赞
actionRoutes.post("/:key/toggle-like", authMiddleware, async (c) => {
  const key = c.req.param("key");
  const kv = c.env.oh_file_url;

  try {
    const { value, metadata } = await kv.getWithMetadata<FileMetadata>(key);

    if (!metadata) {
      return fail(c, `File metadata not found for key: ${key}`, 404);
    }

    metadata.liked = !metadata.liked;
    await kv.put(key, value, { metadata });

    // 收藏状态同步到索引
    await addToIndex(kv, key, metadata);

    return ok(c, { liked: metadata.liked });
  } catch (e: any) {
    console.error("Toggle like error:", e);
    return fail(c, `Failed to toggle like: ${e.message}`, 500);
  }
});

// 删除文件 (硬删除)
actionRoutes.delete("/:key", authMiddleware, async (c) => {
  const key = c.req.param("key");
  const env = c.env;

  try {
    const db = DBAdapterFactory.getAdapter(env);

    // 删除前读取元数据，用于传输历史展示文件名
    const { metadata } =
      (await env.oh_file_url.getWithMetadata<FileMetadata>(key)) || {};

    // 分片多的大文件一次删不完（50 subrequest 上限），本次先删一部分，
    // 剩余分片留在 KV，前端按 pendingChunks 继续调用同一个接口
    const { isDeleted, tgDeleted, pendingChunks } = await db.delete(key, {
      maxChunks: 30,
    });
    if (pendingChunks) {
      return ok(c, { key, pendingChunks }, "Delete partially completed");
    }
    if (!isDeleted) {
      return c.json({ success: false, message: "Failed to delete file" }, 404);
    }

    // 连带删除内嵌封面（隐藏图片），避免孤儿文件
    const coverKey = getCoverKeyFromThumbUrl(metadata?.thumbUrl);
    if (coverKey) {
      await db.delete(coverKey).catch(() => {});
      await removeFromIndex(env.oh_file_url, coverKey).catch(() => {});
    }

    await removeFromIndex(env.oh_file_url, key);

    const url = new URL(c.req.url);
    await deleteCache(c.req.raw);
    await deleteFileCache(url.origin, key);

    await recordTransfer(
      env.oh_file_url,
      {
        type: TransferType.Delete,
        key,
        fileName: metadata?.fileName || key,
        fileSize: metadata?.fileSize || 0,
        status: TransferStatus.Success,
      },
      c.executionCtx.waitUntil.bind(c.executionCtx)
    );
    broadcastFilesChanged(undefined, "delete");

    return ok(c, { key, tgDeleted }, "File permanently deleted");
  } catch (error: any) {
    console.error("Delete file error:", error);
    return fail(c, `Failed to delete file: ${error.message}`, 500);
  }
});
