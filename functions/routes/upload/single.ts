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
    };

    const { key } = await dbAdapter.uploadFile(
      uploadFile,
      metadata,
      c.executionCtx.waitUntil.bind(c.executionCtx)
    );
    await addToIndex(c.env.oh_file_url, key, metadata);
    await recordTransfer(c.env.oh_file_url, {
      type: TransferType.Upload,
      key,
      fileName: metadata.fileName,
      fileSize: metadata.fileSize,
      status: TransferStatus.Success,
    });
    broadcastFilesChanged(undefined, "upload");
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
