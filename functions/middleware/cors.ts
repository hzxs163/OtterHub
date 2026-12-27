import { cors } from "hono/cors";
import type { Context, Next } from "hono";
import type { Env } from "../types/hono";

const corsHandler = cors({
  origin: (origin) => origin || "*",
  allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
  allowHeaders: ["Content-Type", "Authorization", "Range"],
  exposeHeaders: ["Content-Length", "Content-Range"],
  maxAge: 86400,
  credentials: true,
});

// WebDAV 客户端依赖 OPTIONS 返回 DAV 能力头，不能被 CORS 中间件拦截成 204
export const corsMiddleware = async (c: Context, next: Next) => {
  if (c.req.method === "OPTIONS" && c.req.path.startsWith("/webdav")) {
    await next();
    return;
  }
  return corsHandler(c, next);
};
