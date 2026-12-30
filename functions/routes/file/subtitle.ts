import { Hono } from "hono";
import { FileType, FileMetadata } from "@shared/types";
import { authMiddleware } from "../../middleware/auth";
import { DBAdapterFactory } from "@utils/db-adapter";
import { readIndex } from "@utils/webdav-index";
import type { Env } from "../../types/hono";
import { fail, ok } from "@utils/response";

export const subtitleRoutes = new Hono<{ Bindings: Env }>();

const SUBTITLE_EXTS = /\.(srt|ass|ssa|vtt|sub)$/i;

/** 去除扩展名后的文件名（小写，用于匹配同名字幕） */
function basenameNoExt(name: string): string {
  const base = name.split("/").pop() ?? name;
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
}

/**
 * 查找并返回视频的同名字幕文件（.srt/.ass/.vtt/.sub）。
 * 通过全站索引按文件名匹配，避免逐个读取 KV。
 */
subtitleRoutes.get("/:key/subtitle", authMiddleware, async (c) => {
  const key = c.req.param("key");
  const kv = c.env.oh_file_url;

  try {
    const { metadata } = await kv.getWithMetadata<FileMetadata>(key);
    if (!metadata?.fileName) {
      return fail(c, "File not found", 404);
    }

    const base = basenameNoExt(metadata.fileName);

    // 优先在视频/文档索引里找同名字幕
    for (const type of [FileType.Video, FileType.Document, FileType.Image]) {
      const entries = await readIndex(kv, type);
      const sub = entries.find(
        (e) => SUBTITLE_EXTS.test(e.name) && basenameNoExt(e.name) === base
      );
      if (sub) {
        const db = DBAdapterFactory.getAdapter(c.env);
        const resp = await db.get(sub.key, c.req.raw);
        // <track> 需要明确的字幕 MIME，否则浏览器可能拒绝加载
        const headers = new Headers(resp.headers);
        headers.set("Content-Type", "text/vtt; charset=utf-8");
        return new Response(resp.body, {
          status: resp.status,
          statusText: resp.statusText,
          headers,
        });
      }
    }

    return fail(c, "No subtitle found", 404);
  } catch (e: any) {
    return fail(c, `Failed to fetch subtitle: ${e.message}`, 500);
  }
});

/**
 * 检查视频是否存在同名字幕（轻量接口，供前端决定是否显示字幕按钮）。
 */
subtitleRoutes.get("/:key/has-subtitle", authMiddleware, async (c) => {
  const key = c.req.param("key");
  const kv = c.env.oh_file_url;

  try {
    const { metadata } = await kv.getWithMetadata<FileMetadata>(key);
    if (!metadata?.fileName) {
      return fail(c, "File not found", 404);
    }
    const base = basenameNoExt(metadata.fileName);

    let found = false;
    for (const type of [FileType.Video, FileType.Document, FileType.Image]) {
      const entries = await readIndex(kv, type);
      found = entries.some(
        (e) => SUBTITLE_EXTS.test(e.name) && basenameNoExt(e.name) === base
      );
      if (found) break;
    }

    return ok(c, { hasSubtitle: found });
  } catch (e: any) {
    return fail(c, `Failed to check subtitle: ${e.message}`, 500);
  }
});
