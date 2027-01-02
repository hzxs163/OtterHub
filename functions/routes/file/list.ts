import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { FileType, FileMetadata, FileTag } from "@shared/types";
import type { Env } from "../../types/hono";
import { fail, ok } from "@utils/response";
import { authMiddleware } from "../../middleware/auth";
import {
  queryIndex,
  readIndex,
  selfHealStep,
  type WebdavIndexEntry,
} from "@utils/webdav-index";
import type { FileItem, ListFilesResponse } from "@shared/types";

export const listRoutes = new Hono<{ Bindings: Env }>();

const toFileItem = (entry: WebdavIndexEntry): FileItem => ({
  name: entry.key,
  metadata: {
    fileName: entry.name,
    fileSize: entry.size,
    uploadedAt: entry.mtime,
    liked: entry.liked ?? false,
    tags: entry.tags,
    customTags: entry.customTags,
    desc: entry.desc,
    thumbUrl: entry.thumbUrl,
    chunkInfo: entry.chunkInfo,
    expiration: entry.expiration,
  } as FileMetadata,
  expiration: entry.expiration,
});

listRoutes.get(
  "/list",
  authMiddleware,
  zValidator(
    "query",
    z.object({
      limit: z
        .string()
        .optional()
        .transform((val) => (val ? parseInt(val, 10) : 50)),
      cursor: z.string().optional(),
      fileType: z.enum(FileType).optional(),
      // 索引模式：直接返回带 metadata 的完整条目，避免逐个读取 KV
      index: z
        .string()
        .optional()
        .transform((val) => val === "1"),
      search: z.string().optional(),
      liked: z
        .string()
        .optional()
        .transform((val) => val === "1"),
      tags: z
        .string()
        .optional()
        .transform((val) =>
          val ? (val.split(",").filter(Boolean) as FileTag[]) : undefined
        ),
      customTags: z
        .string()
        .optional()
        .transform((val) => (val ? val.split(",").filter(Boolean) : undefined)),
      dateStart: z
        .string()
        .optional()
        .transform((val) => (val ? parseInt(val, 10) : undefined)),
      dateEnd: z
        .string()
        .optional()
        .transform((val) => (val ? parseInt(val, 10) : undefined)),
      sortType: z.enum(["uploadedAt", "name", "fileSize"]).optional(),
      sortOrder: z.enum(["asc", "desc"]).optional(),
    })
  ),
  async (c) => {
    const {
      limit,
      cursor,
      fileType,
      index,
      search,
      liked,
      tags,
      customTags,
      dateStart,
      dateEnd,
      sortType,
      sortOrder,
    } = c.req.valid("query");
    const kv = c.env.oh_file_url;

    if (limit < 1) {
      return fail(c, "Invalid limit parameter", 400);
    }

    // 索引模式：从全站索引读取（含搜索/筛选/排序/分页）
    // 未指定类型时保持旧的 kv.list 行为，避免语义变化
    if (index && fileType) {
      try {
        const type = fileType ?? FileType.Image;
        const result = await queryIndex(kv, type, {
          search,
          liked,
          tags,
          customTags,
          dateStart,
          dateEnd,
          sortType,
          sortOrder,
          limit,
          offset: cursor ? parseInt(cursor, 10) : 0,
        });

        // 响应后后台推进索引自愈，不阻塞本次请求
        c.executionCtx.waitUntil(selfHealStep(kv).catch(() => {}));

        return ok(c, {
          keys: result.items.map(toFileItem),
          list_complete: result.list_complete,
          cursor: result.cursor,
          total: result.total,
        } as ListFilesResponse & { total: number });
      } catch (err) {
        console.error("[Index:list] error:", err);
        // 索引不可用时回退到普通 list
      }
    }

    const options = {
      prefix: fileType ? `${fileType}:` : undefined,
      limit: Math.min(limit, 1000),
      cursor,
    };

    try {
      const result = await kv.list(options);
      return ok(c, {
        success: true,
        data: {
          keys: result.keys,
          list_complete: result.list_complete,
          cursor: result.cursor,
        },
      });
    } catch (err) {
      console.error("[KV:list] error:", err);
      return fail(c, "Failed to fetch files");
    }
  }
);
