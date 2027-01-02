import { Hono } from "hono";
import { FileMetadata, FileType } from "@shared/types";
import { authMiddleware } from "../../middleware/auth";
import { DBAdapterFactory } from "@utils/db-adapter";
import { addToIndex, removeFromIndex } from "@utils/webdav-index";
import { recordTransfer } from "@utils/transfer-history";
import { broadcastFilesChanged } from "@utils/sse";
import { TransferStatus, TransferType } from "@shared/types";
import type { Env } from "../../types/hono";
import { fail, ok } from "@utils/response";

export const saveRoutes = new Hono<{ Bindings: Env }>();

/**
 *保存在线编辑的文本内容。
 * Telegram 文件不可变，因此保存 = 上传新版本 + 删除旧版本。
 */
saveRoutes.post("/:key/save", authMiddleware, async (c) => {
  const key = c.req.param("key");
  const kv = c.env.oh_file_url;

  try {
    const { metadata } = await kv.getWithMetadata<FileMetadata>(key);
    if (!metadata?.fileName) {
      return fail(c, "File not found", 404);
    }

    const text = await c.req.text();
    const db = DBAdapterFactory.getAdapter(c.env);

    // 上传新版本（沿用原文件名与类型）
    const blob = new Blob([text], { type: "text/plain; charset=utf-8" });
    const newMetadata = {
      ...metadata,
      fileSize: text.length,
      uploadedAt: Date.now(),
    };
    const { key: newKey } = await db.uploadFile(
      blob,
      newMetadata,
      c.executionCtx.waitUntil.bind(c.executionCtx)
    );

    // 删除旧版本
    await db.delete(key).catch(() => {});

    // 索引与历史
    await removeFromIndex(kv, key);
    await addToIndex(kv, newKey, newMetadata);
    await recordTransfer(
      kv,
      {
        type: TransferType.Upload,
        key: newKey,
        fileName: newMetadata.fileName,
        fileSize: newMetadata.fileSize,
        status: TransferStatus.Success,
      },
      c.executionCtx.waitUntil.bind(c.executionCtx)
    );
    broadcastFilesChanged(undefined, "save");

    return ok(c, { key: newKey }, "Saved");
  } catch (e: any) {
    console.error("Save file error:", e);
    return fail(c, `Failed to save file: ${e.message}`, 500);
  }
});
