import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth";
import { clearAllCache } from "@utils/cache";
import type { Env } from "../types/hono";
import { fail, ok } from "@utils/response";

export const cacheRoutes = new Hono<{ Bindings: Env }>();

cacheRoutes.use("*", authMiddleware);

// 清空全部 HTTP 响应缓存
cacheRoutes.post("/clear", async (c) => {
  try {
    const deleted = await clearAllCache(c.env.oh_file_url);
    return ok(c, { deleted }, "Cache cleared");
  } catch (e: any) {
    return fail(c, `Failed to clear cache: ${e.message}`, 500);
  }
});
