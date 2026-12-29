import { ChunkInfo, FileMetadata, FileType, FileTag } from "@shared/types";
import { getContentTypeByExt } from "@utils/file";

type KVLike = {
  get(key: string): Promise<any>;
  put(key: string, value: any, options?: any): Promise<void>;
  list(options?: any): Promise<any>;
  getWithMetadata<T = unknown>(
    key: string
  ): Promise<{ value: any; metadata: T }>;
};

/**
 * 全站文件索引（manifest）
 *
 * 背景：Workers 免费版每请求最多 50 个 subrequest，而 KV list 不返回 metadata，
 * 逐个读取文件名/大小会把 2000 个文件的列目录请求撑爆。
 * 因此每个文件类型维护一个 KV 条目，存扁平文件清单：
 *   wd:index:<type> -> [{ key, name, size, mtime, contentType, liked, tags, ... }]
 *
 * 索引在每次写入时增量维护（上传/删除/回收站/改名/收藏/Telegram 收录），
 * 网页列表、搜索、筛选、排序与 WebDAV 的 PROPFIND/GET 都只读索引，复杂度为 O(1)。
 *
 * 与旧版兼容：历史索引条目没有 readable 字段，读取时按 true 处理。
 */

export type WebdavIndexEntry = {
  key: string;
  name: string;
  size: number;
  mtime: number;
  contentType: string;
  liked?: boolean;
  tags?: FileTag[];
  customTags?: string[];
  desc?: string;
  thumbUrl?: string;
  chunkInfo?: ChunkInfo;
  /** 分片文件是否已完整可读；历史条目缺省视为可读 */
  readable?: boolean;
};

/** 网页列表使用的别名（含义与 WebdavIndexEntry 完全一致） */
export type FileIndexEntry = WebdavIndexEntry;

const INDEX_PREFIX = "wd:index:";

const TYPE_BY_PREFIX: Record<string, FileType> = {
  [FileType.Image]: FileType.Image,
  [FileType.Audio]: FileType.Audio,
  [FileType.Video]: FileType.Video,
  [FileType.Document]: FileType.Document,
  [FileType.Trash]: FileType.Trash,
};

export function indexKey(type: FileType): string {
  return `${INDEX_PREFIX}${type}`;
}

function typeFromKey(key: string): FileType | null {
  return TYPE_BY_PREFIX[key.split(":")[0]] ?? null;
}

/** 分片文件必须完整才可读 */
export function isReadable(metadata: FileMetadata | null): boolean {
  if (!metadata) return false;
  const info = metadata.chunkInfo;
  if (info && info.total > 0) {
    return (info.uploadedIndices?.length ?? 0) >= info.total;
  }
  return true;
}

function toEntry(key: string, metadata: FileMetadata): WebdavIndexEntry {
  const name = metadata.fileName || key;
  const ext = name.includes(".") ? name.split(".").pop()! : "";
  return {
    key,
    name,
    size: metadata.fileSize ?? 0,
    mtime: metadata.uploadedAt ?? Date.now(),
    contentType: getContentTypeByExt(ext),
    liked: metadata.liked ?? false,
    tags: metadata.tags,
    customTags: metadata.customTags,
    desc: metadata.desc,
    thumbUrl: metadata.thumbUrl,
    chunkInfo: metadata.chunkInfo,
    readable: isReadable(metadata),
  };
}

export async function readIndex(
  kv: KVLike,
  type: FileType
): Promise<WebdavIndexEntry[]> {
  const raw = await kv.get(indexKey(type));
  if (!raw) return [];
  try {
    return JSON.parse(raw) as WebdavIndexEntry[];
  } catch {
    return [];
  }
}

async function writeIndex(
  kv: KVLike,
  type: FileType,
  entries: WebdavIndexEntry[]
): Promise<void> {
  await kv.put(indexKey(type), JSON.stringify(entries));
}

function sortEntries(entries: WebdavIndexEntry[]): WebdavIndexEntry[] {
  return [...entries].sort((a, b) => a.name.localeCompare(b.name));
}

export async function addToIndex(
  kv: KVLike,
  key: string,
  metadata: FileMetadata
): Promise<void> {
  const type = typeFromKey(key);
  if (!type) return;

  const entries = await readIndex(kv, type);
  const entry = toEntry(key, metadata);
  const idx = entries.findIndex((e) => e.key === key);
  if (idx >= 0) {
    entries[idx] = entry;
  } else {
    entries.push(entry);
  }
  await writeIndex(kv, type, sortEntries(entries));
}

export async function removeFromIndex(kv: KVLike, key: string): Promise<void> {
  const type = typeFromKey(key);
  if (!type) return;

  const entries = await readIndex(kv, type);
  const next = entries.filter((e) => e.key !== key);
  if (next.length !== entries.length) {
    await writeIndex(kv, type, next);
  }
}

/** 重建某一类型目录的索引（分页，避免超过免费版 subrequest 限制） */
export async function rebuildIndexPage(
  kv: KVLike,
  type: FileType,
  cursor?: string,
  page = 40
): Promise<{ processed: number; cursor?: string; done: boolean }> {
  const res = await kv.list({ prefix: `${type}:`, limit: page, cursor });

  const entries = await readIndex(kv, type);
  const map = new Map(entries.map((e) => [e.key, e]));

  for (const k of res.keys) {
    const { metadata } = await kv.getWithMetadata<FileMetadata>(k.name);
    if (!metadata) {
      map.delete(k.name);
      continue;
    }
    map.set(k.name, toEntry(k.name, metadata));
  }

  await writeIndex(kv, type, sortEntries([...map.values()]));

  return {
    processed: res.keys.length,
    cursor: res.cursor,
    done: res.list_complete,
  };
}

// ==========================================
// 网页列表查询（搜索 / 筛选 / 排序 / 分页）
// ==========================================

export type IndexQuery = {
  search?: string;
  liked?: boolean;
  tags?: FileTag[];
  customTags?: string[];
  dateStart?: number;
  dateEnd?: number;
  sortType?: "uploadedAt" | "name" | "fileSize";
  sortOrder?: "asc" | "desc";
  limit?: number;
  offset?: number;
};

export type IndexQueryResult = {
  items: WebdavIndexEntry[];
  total: number;
  limit: number;
  offset: number;
  list_complete: boolean;
  cursor?: string;
};

function matchesQuery(entry: WebdavIndexEntry, q: IndexQuery): boolean {
  if (q.search) {
    const needle = q.search.trim().toLowerCase();
    const name = (entry.name || "").toLowerCase();
    const desc = (entry.desc || "").toLowerCase();
    const tagText = ((entry.tags || []) as string[])
      .concat(entry.customTags || [])
      .join(" ")
      .toLowerCase();
    if (
      !name.includes(needle) &&
      !desc.includes(needle) &&
      !tagText.includes(needle)
    ) {
      return false;
    }
  }
  if (q.liked && !entry.liked) return false;
  if (q.tags && q.tags.length > 0) {
    const entryTags = entry.tags || [];
    if (!q.tags.every((t) => entryTags.includes(t))) return false;
  }
  if (q.customTags && q.customTags.length > 0) {
    const entryCustom = entry.customTags || [];
    if (!q.customTags.every((t) => entryCustom.includes(t))) return false;
  }
  if (q.dateStart && entry.mtime < q.dateStart) return false;
  if (q.dateEnd && entry.mtime > q.dateEnd) return false;
  return true;
}

function compareEntries(
  a: WebdavIndexEntry,
  b: WebdavIndexEntry,
  sortType: IndexQuery["sortType"]
): number {
  switch (sortType) {
    case "name":
      return (a.name || "").localeCompare(b.name || "");
    case "fileSize":
      return (a.size || 0) - (b.size || 0);
    case "uploadedAt":
    default:
      return (a.mtime || 0) - (b.mtime || 0);
  }
}

/**
 * 按查询条件读取某一类型的索引条目。
 * 分页采用偏移量（offset）游标，避免一次性返回整数组。
 */
export async function queryIndex(
  kv: KVLike,
  type: FileType,
  query: IndexQuery = {}
): Promise<IndexQueryResult> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 1000);
  const offset = Math.max(query.offset ?? 0, 0);

  const entries = await readIndex(kv, type);
  const filtered = entries.filter((e) => matchesQuery(e, query));
  const sorted = [...filtered].sort((a, b) =>
    compareEntries(a, b, query.sortType)
  );
  if (query.sortOrder === "desc") sorted.reverse();

  const page = sorted.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  const list_complete = nextOffset >= sorted.length;

  return {
    items: page,
    total: sorted.length,
    limit,
    offset,
    list_complete,
    cursor: list_complete ? undefined : String(nextOffset),
  };
}

/** 判断索引条目是否可读（WebDAV 用；历史条目缺省视为可读） */
export function isEntryReadable(entry: WebdavIndexEntry): boolean {
  return entry.readable !== false;
}
