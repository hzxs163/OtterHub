import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { authMiddleware } from "../middleware/auth";
import {
  clearTransferHistory,
  getTransferHistory,
} from "@utils/transfer-history";
import type { Env } from "../types/hono";
import { fail, ok } from "@utils/response";

export const transferRoutes = new Hono<{ Bindings: Env }>();

transferRoutes.use("*", authMiddleware);

// 获取传输历史
transferRoutes.get(
  "/history",
  zValidator(
    "query",
    z.object({
      limit: z
        .string()
        .optional()
        .transform((val) => (val ? parseInt(val, 10) : 100)),
    })
  ),
  async (c) => {
    const { limit } = c.req.valid("query");
    try {
      const records = await getTransferHistory(
        c.env.oh_file_url,
        Math.min(Math.max(limit, 1), 200)
      );
      return ok(c, records);
    } catch (e: any) {
      return fail(c, `Failed to fetch transfer history: ${e.message}`, 500);
    }
  }
);

// 清空传输历史
transferRoutes.delete("/history", async (c) => {
  try {
    await clearTransferHistory(c.env.oh_file_url);
    return ok(c, null, "Transfer history cleared");
  } catch (e: any) {
    return fail(c, `Failed to clear transfer history: ${e.message}`, 500);
  }
});
