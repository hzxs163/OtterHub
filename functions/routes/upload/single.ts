import { Hono } from "hono";
import {
  FileMetadata,
  MAX_FILENAME_LENGTH,
  TransferStatus,
  TransferType,
} from "@shared/types";
import { DBAdapterFactory } from "@utils/db-adapter";
import { addToIndex } from "@utils/webdav-index";
import { recordTransfer } from "@utils/transfer-history";
import { broadcastFilesChanged } from "@utils/sse";
import type { Env } from "../../types/hono";
import { fail, ok } from "@utils/response";
import { normalizeUploadTags, parseUploadTags } from "@utils/upload-tags";

export const singleUploadRoutes = new Hono<{ Bindings: Env }>();

singleUploadRoutes.post("/", async (c) => {
  try {
    const formData = await c.req.formData();
    const uploadFile = formData.get("file");

    if (!uploadFile || !(uploadFile instanceof File)) {
      return fail(c, "No file uploaded", 400);
    }

    const fileName = uploadFile.name.substring(0, MAX_FILENAME_LENGTH);
    const fileSize = uploadFile.size;
    const isNsfw = formData.get("nsfw") === "true";
    // 隐藏条目（如音频内嵌封面）：不进文件列表索引
    const isHidden = formData.get("hidden") === "true";
    const rawTags = formData.get("tags");
    const tags =
      typeof rawTags === "string" ? parseUploadTags(rawTags) : undefined;
    const rawCustomTags = formData.get("customTags");
    const customTags =
      typeof rawCustomTags === "string" ? JSON.parse(rawCustomTags) : undefined;

    const dbAdapter = DBAdapterFactory.getAdapter(c.env);
    const metadata: FileMetadata = {
      fileName,
      fileSize,
      uploadedAt: Date.now(),
      liked: false,
      tags: normalizeUploadTags(tags, { forceNsfw: isNsfw, customTags }).tags,
      customTags: normalizeUploadTags(tags, { forceNsfw: isNsfw, customTags })
        .customTags,
      hidden: isHidden || undefined,
    };

    // 音频内嵌封面：前端提取后作为 cover 一并上传，
    // 封面单独存为图片并关联到音频的 thumbUrl（不进入文件列表索引）
    const coverFile = formData.get("cover");
    let thumbUrl: string | undefined;
    if (coverFile instanceof File && coverFile.size > 0) {
      const ext = coverFile.name.split(".").pop()?.toLowerCase() || "jpg";
      const coverMeta: FileMetadata = {
        fileName: `${fileName}_cover.${ext}`,
        fileSize: coverFile.size,
        uploadedAt: Date.now(),
        liked: false,
        tags: [],
        hidden: true,
      };
      const { key: coverKey } = await dbAdapter.uploadFile(
        coverFile,
        coverMeta,
        c.executionCtx.waitUntil.bind(c.executionCtx)
      );
      thumbUrl = `/file/${coverKey}`;
    }

    if (thumbUrl) {
      metadata.thumbUrl = thumbUrl;
    }

    const { key } = await dbAdapter.uploadFile(
      uploadFile,
      metadata,
      c.executionCtx.waitUntil.bind(c.executionCtx)
    );

    // 隐藏条目不进索引、不广播、不记传输历史
    if (!isHidden) {
      await addToIndex(c.env.oh_file_url, key, metadata);
      await recordTransfer(
        c.env.oh_file_url,
        {
          type: TransferType.Upload,
          key,
          fileName: metadata.fileName,
          fileSize: metadata.fileSize,
          status: TransferStatus.Success,
        },
        c.executionCtx.waitUntil.bind(c.executionCtx)
      );
      broadcastFilesChanged(undefined, "upload");
    }

    return ok(c, key);
  } catch (error: any) {
    console.error("Upload error:", error);
    if (
      error.message?.startsWith("Invalid tag") ||
      error.message === "Invalid tags payload"
    ) {
      return fail(c, error.message, 400);
    }
    return fail(c, `Failed to upload file: ${error.message}`, 500);
  }
});
