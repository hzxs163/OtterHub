import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth";
import { registerSse } from "@utils/sse";
import { EVENTS_VERSION_KEY } from "@utils/webdav-index";
import { ok } from "@utils/response";
import type { Env } from "../types/hono";

export const eventsRoutes = new Hono<{ Bindings: Env }>();

// SSE 只在单个 isolate 内广播；前端定期比对这个版本号兜底
eventsRoutes.get("/version", authMiddleware, async (c) => {
  const version = (await c.env.oh_file_url.get(EVENTS_VERSION_KEY)) || "0";
  return ok(c, { version });
});

// SSE：文件变化实时推送
eventsRoutes.get("/", authMiddleware, (c) => {
  const stream = new ReadableStream({
    start(controller) {
      const unregister = registerSse(controller);

      // 心跳，避免空闲连接被中间节点断开
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(new TextEncoder().encode(": heartbeat\n\n"));
        } catch {
          clearInterval(heartbeat);
        }
      }, 25000);

      // 客户端断开时清理
      c.req.raw.signal.addEventListener("abort", () => {
        clearInterval(heartbeat);
        unregister();
      });

      // 初始连接确认
      controller.enqueue(new TextEncoder().encode(": connected\n\n"));
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
});
