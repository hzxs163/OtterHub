import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { signJWT } from "@utils/auth";

import type { Env } from "../types/hono";
import { fail, ok } from "@utils/response";

export const authRoutes = new Hono<{ Bindings: Env }>();

// 登录 Cookie 有效期：与 JWT 的 7 天保持一致，避免每天被踢下线
const AUTH_COOKIE_MAX_AGE = 7 * 24 * 60 * 60;

// 登录失败限流：同一 IP 连续失败 N 次后锁定一段时间（计数存 KV）
const LOGIN_FAIL_LIMIT = 5;
const LOGIN_LOCK_SECONDS = 10 * 60;
const LOGIN_FAIL_TTL_SECONDS = 10 * 60;

function getClientIp(c: any): string {
  return (
    c.req.header("CF-Connecting-IP") ||
    c.req.header("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

authRoutes.post(
  "/login",
  zValidator(
    "json",
    z.object({
      password: z.string().min(1, "Password required"),
    })
  ),
  async (c) => {
    const { password } = c.req.valid("json");
    const env = c.env;
    const kv = env.oh_file_url;
    const ip = getClientIp(c);
    const failKey = `login:fail:${ip}`;
    const lockKey = `login:lock:${ip}`;

    const lockedRaw = await kv.get(lockKey);
    if (lockedRaw) {
      const retryAfter = Number(lockedRaw) || LOGIN_LOCK_SECONDS;
      c.header("Retry-After", String(retryAfter));
      return fail(c, "登录失败次数过多，请稍后再试", 429);
    }

    if (!password || password !== env.PASSWORD) {
      const current = Number((await kv.get(failKey)) || 0) + 1;
      if (current >= LOGIN_FAIL_LIMIT) {
        await kv.put(lockKey, String(LOGIN_LOCK_SECONDS), {
          expirationTtl: LOGIN_LOCK_SECONDS,
        });
        await kv.delete(failKey);
        return fail(c, "登录失败次数过多，请稍后再试", 429);
      }
      await kv.put(failKey, String(current), {
        expirationTtl: LOGIN_FAIL_TTL_SECONDS,
      });
      return fail(c, "Unauthorized", 401);
    }

    // 登录成功清空失败计数
    await kv.delete(failKey).catch(() => {});

    // 未配置 JWT_SECRET 时拒绝签发，禁止回退到密码或硬编码密钥
    if (!env.JWT_SECRET) {
      return fail(c, "Server misconfigured: JWT_SECRET is required", 500);
    }
    const secret = env.JWT_SECRET;
    const token = await signJWT(secret);

    const isSecure = c.req.url.startsWith("https");
    // Set Cookie
    const cookie = [
      `auth=${token}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${AUTH_COOKIE_MAX_AGE}`,
      isSecure ? "Secure" : "",
    ]
      .filter(Boolean)
      .join("; ");

    c.header("Set-Cookie", cookie);
    return ok(c, { token }, "Login successful", 200);
  }
);

authRoutes.post("/logout", (c) => {
  const isSecure = c.req.url.startsWith("https");
  const cookie = [
    "auth=",
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    isSecure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");

  c.header("Set-Cookie", cookie);
  return ok(c, null, "Logout successful", 200);
});
