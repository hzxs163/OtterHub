import { Hono } from "hono";
import type { Context } from "hono";
import { FileType } from "@shared/types";
import { DBAdapterFactory } from "@utils/db-adapter";
import { basicAuthMiddleware } from "middleware/auth";
import {
  readIndex,
  rebuildIndexPage,
  selfHealStep,
  isEntryReadable,
  type WebdavIndexEntry,
} from "@utils/webdav-index";
import type { Env } from "../types/hono";

export const webdavRoutes = new Hono<{ Bindings: Env }>();

// 只读 WebDAV：供 OpenList / rclone / Cyberduck 等客户端读取文件
// 虚拟目录按文件类型划分：/img、/audio、/video、/doc
// 目录结构来自 wd:index:<type> 索引（见 utils/webdav-index.ts），
// 读写都是 O(1) 次 KV 操作，避免免费版 Workers 50 subrequests/请求的限制
const TYPE_DIRS: { type: FileType; dir: string }[] = [
  { type: FileType.Image, dir: "img" },
  { type: FileType.Audio, dir: "audio" },
  { type: FileType.Video, dir: "video" },
  { type: FileType.Document, dir: "doc" },
];

// Hono 的 all() 不覆盖 PROPFIND/MKCOL 等 WebDAV 方法，需显式注册
const WEBDAV_METHODS = [
  "OPTIONS",
  "PROPFIND",
  "GET",
  "HEAD",
  "PUT",
  "DELETE",
  "MKCOL",
  "MOVE",
  "COPY",
  "LOCK",
  "UNLOCK",
  "PROPPATCH",
];

webdavRoutes.use("*", basicAuthMiddleware);

// 手动重建某一类型的索引（修复索引漂移）；需注册在 catch-all 之前
webdavRoutes.post("/rebuild", async (c) => {
  let body: { type?: FileType; cursor?: string } = {};
  try {
    body = await c.req.json();
  } catch {
    // 无 body，使用默认值
  }
  const type = TYPE_DIRS.some((t) => t.type === body.type) ? body.type! : null;
  if (!type) {
    return c.json({ success: false, message: "Invalid type" }, 400);
  }

  const result = await rebuildIndexPage(c.env.oh_file_url, type, body.cursor);
  return c.json({ success: true, data: result });
});

webdavRoutes.on(WEBDAV_METHODS, "/", handleRequest);
webdavRoutes.on(WEBDAV_METHODS, "/*", handleRequest);

async function handleRequest(c: Context) {
  switch (c.req.method) {
    case "OPTIONS":
      return handleOptions(c);
    case "PROPFIND":
      return handlePropfind(c);
    case "GET":
    case "HEAD":
      return handleGet(c);
    default:
      c.header("Allow", "OPTIONS, PROPFIND, GET, HEAD");
      return c.text("405 Method Not Allowed", 405);
  }
}

function handleOptions(c: Context) {
  return new Response(null, {
    status: 200,
    headers: {
      DAV: "1",
      "MS-Author-Via": "DAV",
      Allow: "OPTIONS, PROPFIND, GET, HEAD",
      "Accept-Ranges": "bytes",
    },
  });
}

function parseDepth(depth: string | undefined): 0 | 1 {
  // infinity 也只展开一层，控制 subrequest 数量
  return depth === "0" ? 0 : 1;
}

function decodeSegments(c: Context): string[] {
  const raw = c.req.path.replace(/^\/webdav\/?/, "");
  return raw
    .split("/")
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));
}

async function existingTypeDirs(env: Env): Promise<string[]> {
  const res = await env.oh_file_url.list({ prefix: "wd:index:" });
  return res.keys
    .map((k: { name: string }) => k.name.replace("wd:index:", ""))
    .filter((dir: string) => TYPE_DIRS.some((t) => t.type === dir));
}

const XML_ESCAPE_RE = /[&<>"']/g;
const XML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

function escapeXml(s: string): string {
  return String(s).replace(XML_ESCAPE_RE, (ch) => XML_ESCAPE_MAP[ch]);
}

function responseXml(href: string, props: string): string {
  return (
    `<D:response><D:href>${escapeXml(href)}</D:href>` +
    `<D:propstat><D:prop>${props}</D:prop>` +
    `<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
  );
}

function collectionProps(name: string): string {
  return (
    `<D:displayname>${escapeXml(name)}</D:displayname>` +
    `<D:resourcetype><D:collection/></D:resourcetype>`
  );
}

function fileProps(entry: WebdavIndexEntry): string {
  return (
    `<D:displayname>${escapeXml(entry.name)}</D:displayname>` +
    `<D:resourcetype/>` +
    `<D:getcontentlength>${entry.size}</D:getcontentlength>` +
    `<D:getcontenttype>${escapeXml(entry.contentType)}</D:getcontenttype>` +
    `<D:getlastmodified>${new Date(entry.mtime).toUTCString()}</D:getlastmodified>` +
    `<D:getetag>"${escapeXml(entry.key)}"</D:getetag>`
  );
}

function multistatus(responses: string[]): Response {
  const body =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<D:multistatus xmlns:D="DAV:">${responses.join("")}</D:multistatus>`;
  return new Response(body, {
    status: 207,
    headers: {
      "Content-Type": "text/xml; charset=utf-8",
      DAV: "1",
      "MS-Author-Via": "DAV",
    },
  });
}

function notFound(c: Context): Response {
  return c.text("404 Not Found", 404);
}

async function handlePropfind(c: Context) {
  const depth = parseDepth(c.req.header("Depth"));
  const segments = decodeSegments(c);
  const kv = c.env.oh_file_url;

  // 响应后后台推进索引自愈，不阻塞本次请求
  c.executionCtx.waitUntil(selfHealStep(kv).catch(() => {}));

  // 根目录：列出存在索引的类型目录
  if (segments.length === 0) {
    const self = responseXml("/webdav/", collectionProps("webdav"));
    if (depth === 0) return multistatus([self]);
    const dirs = await existingTypeDirs(c.env);
    const children = dirs.map((d) =>
      responseXml(`/webdav/${d}/`, collectionProps(d))
    );
    return multistatus([self, ...children]);
  }

  // 类型目录：列出索引中的文件
  if (segments.length === 1) {
    const typeDir = TYPE_DIRS.find((t) => t.dir === segments[0]);
    if (!typeDir) return notFound(c);

    const self = responseXml(
      `/webdav/${typeDir.dir}/`,
      collectionProps(typeDir.dir)
    );
    if (depth === 0) return multistatus([self]);

    const entries = await readIndex(kv, typeDir.type);
    const children = entries
      .filter(isEntryReadable)
      .map((f) =>
        responseXml(
          `/webdav/${typeDir.dir}/${encodeURIComponent(f.name)}`,
          fileProps(f)
        )
      );
    return multistatus([self, ...children]);
  }

  // 单个文件：Depth 0 返回该文件属性
  if (segments.length === 2) {
    const typeDir = TYPE_DIRS.find((t) => t.dir === segments[0]);
    if (!typeDir) return notFound(c);

    const entries = await readIndex(kv, typeDir.type);
    const item = entries.find(
      (f) => f.name === segments[1] && isEntryReadable(f)
    );
    if (!item) return notFound(c);

    return multistatus([
      responseXml(
        `/webdav/${typeDir.dir}/${encodeURIComponent(item.name)}`,
        fileProps(item)
      ),
    ]);
  }

  return notFound(c);
}

async function handleGet(c: Context) {
  const segments = decodeSegments(c);
  if (segments.length !== 2) return notFound(c);

  const typeDir = TYPE_DIRS.find((t) => t.dir === segments[0]);
  if (!typeDir) return notFound(c);

  const entries = await readIndex(c.env.oh_file_url, typeDir.type);
  const item = entries.find(
    (f) => f.name === segments[1] && isEntryReadable(f)
  );
  if (!item) return notFound(c);

  const db = DBAdapterFactory.getAdapter(c.env);
  const res = await db.get(item.key, c.req.raw);

  if (!res.ok) return res;

  if (c.req.method === "HEAD") {
    return new Response(null, { status: res.status, headers: res.headers });
  }
  return res;
}
