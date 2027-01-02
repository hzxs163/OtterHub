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
  /** 回收站过期时间（秒级时间戳），仅回收站条目有值 */
  expiration?: number;
  /** 分片文件是否已完整可读；历史条目缺省视为可读 */
  readable?: boolean;
};

/** 网页列表使用的别名（含义与 WebdavIndexEntry 完全一致） */
export type FileIndexEntry = WebdavIndexEntry;

const INDEX_PREFIX = "wd:index:";
/** 索引变更版本号（SSE 兜底轮询用） */
export const EVENTS_VERSION_KEY = "oh:events:version";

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

function toEntry(key: string, metadata: FileMetadata): WebdavIndexEntry | null {
  // 隐藏条目（如音频内嵌封面）不进索引
  if (metadata.hidden) return null;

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
    expiration: metadata.expiration,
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
  // 索引版本号：SSE 只在单个 isolate 内广播，多实例时前端靠轮询它兜底
  await kv.put(EVENTS_VERSION_KEY, `${Date.now()}:${Math.random()}`);
}

function sortEntries(entries: WebdavIndexEntry[]): WebdavIndexEntry[] {
  return [...entries].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 索引是整份 JSON，并发「读-改-写」会互相覆盖（后写的把先写的抹掉）。
 * 写完回读校验自己那条是否还在，不在就重试，尽量降低丢条目概率。
 */
const INDEX_WRITE_RETRIES = 3;

async function hasEntry(
  kv: KVLike,
  type: FileType,
  key: string,
  expected: WebdavIndexEntry | null
): Promise<boolean> {
  const current = await readIndex(kv, type);
  const found = current.find((e) => e.key === key);
  if (expected === null) return !found;
  if (!found) return false;
  return found.name === expected.name && found.mtime === expected.mtime;
}

/**
 * 同一 isolate 内的索引写入串行化：批量改名/打标签会并发打多个 PATCH，
 * 整份索引的读-改-写若不串行，后写的会把先写的覆盖掉。
 */
let indexWriteChain: Promise<unknown> = Promise.resolve();

function enqueueIndexWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = indexWriteChain.then(task, task);
  indexWriteChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function addToIndexNow(
  kv: KVLike,
  key: string,
  metadata: FileMetadata
): Promise<void> {
  const type = typeFromKey(key);
  if (!type) return;

  const entry = toEntry(key, metadata);
  for (let attempt = 0; attempt < INDEX_WRITE_RETRIES; attempt++) {
    const entries = await readIndex(kv, type);
    if (!entry) {
      // 隐藏条目：确保索引里没有它
      const filtered = entries.filter((e) => e.key !== key);
      if (filtered.length !== entries.length) {
        await writeIndex(kv, type, sortEntries(filtered));
      }
      return;
    }
    const idx = entries.findIndex((e) => e.key === key);
    if (idx >= 0) {
      entries[idx] = entry;
    } else {
      entries.push(entry);
    }
    await writeIndex(kv, type, sortEntries(entries));
    if (await hasEntry(kv, type, key, entry)) return;
  }
}

async function removeFromIndexNow(kv: KVLike, key: string): Promise<void> {
  const type = typeFromKey(key);
  if (!type) return;

  for (let attempt = 0; attempt < INDEX_WRITE_RETRIES; attempt++) {
    const entries = await readIndex(kv, type);
    const next = entries.filter((e) => e.key !== key);
    if (next.length === entries.length) return;
    await writeIndex(kv, type, next);
    if (await hasEntry(kv, type, key, null)) return;
  }
}

export function addToIndex(
  kv: KVLike,
  key: string,
  metadata: FileMetadata
): Promise<void> {
  return enqueueIndexWrite(() => addToIndexNow(kv, key, metadata));
}

export function removeFromIndex(kv: KVLike, key: string): Promise<void> {
  return enqueueIndexWrite(() => removeFromIndexNow(kv, key));
}

/**
 * 批量删除索引条目：一次读、一次写，避免清空回收站时逐条读改写整份索引。
 */
export function removeManyFromIndex(
  kv: KVLike,
  keys: string[]
): Promise<number> {
  return enqueueIndexWrite(async () => {
    const byType = new Map<FileType, Set<string>>();
    for (const key of keys) {
      const type = typeFromKey(key);
      if (!type) continue;
      const set = byType.get(type) ?? new Set<string>();
      set.add(key);
      byType.set(type, set);
    }
    let removed = 0;
    for (const [type, set] of byType) {
      for (let attempt = 0; attempt < INDEX_WRITE_RETRIES; attempt++) {
        const entries = await readIndex(kv, type);
        const remaining = entries.filter((e) => !set.has(e.key));
        removed = entries.length - remaining.length;
        if (removed === 0) break;
        await writeIndex(kv, type, remaining);
        // 回读确认这批 key 都不在了
        const current = await readIndex(kv, type);
        if (!current.some((e) => set.has(e.key))) break;
      }
    }
    return removed;
  });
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
    const entry = toEntry(k.name, metadata);
    if (entry) {
      map.set(k.name, entry);
    } else {
      map.delete(k.name);
    }
  }

  await writeIndex(kv, type, sortEntries([...map.values()]));

  return {
    processed: res.keys.length,
    cursor: res.cursor,
    done: res.list_complete,
  };
}

// ==========================================
// 索引自愈（漂移检测 + 后台重建）
// ==========================================

const INDEX_STATE_KEY = "oh:index:state";
/** 距离上次全量重建超过该时长则触发自愈（毫秒） */
const SELF_HEAL_TTL = 6 * 60 * 60 * 1000; // 6 小时
/** 每次自愈最多处理一页，控制在免费版 50 subrequest 内 */
const SELF_HEAL_PAGE = 40;

type IndexState = {
  lastReconcile?: number;
  /** 进行中的重建游标 */
  cursor?: { type: FileType; cursor?: string };
};

const RECONCILE_TYPES: FileType[] = [
  FileType.Image,
  FileType.Audio,
  FileType.Video,
  FileType.Document,
  FileType.Trash,
];

async function readIndexState(kv: KVLike): Promise<IndexState> {
  const raw = await kv.get(INDEX_STATE_KEY);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as IndexState;
  } catch {
    return {};
  }
}

async function writeIndexState(kv: KVLike, state: IndexState): Promise<void> {
  await kv.put(INDEX_STATE_KEY, JSON.stringify(state));
}

/**
 * 步进式自愈：每次调用最多重建一页（约 40 个键），
 * 通过游标跨多次请求推进，避免单次请求超过免费版
 * 50 subrequest 限制。
 *
 * 触发时机：
 * - 距离上次全量重建超过 SELF_HEAL_TTL；
 * - 或上次重建未完成（游标还在）。
 *
 * 供读取路径在响应后用 waitUntil 后台调用，不阻塞响应。
 */
export async function selfHealStep(
  kv: KVLike
): Promise<{ worked: boolean; done: boolean }> {
  const state = await readIndexState(kv);

  // 还有未完成的重建 → 继续
  let type = state.cursor?.type;
  let cursor = state.cursor?.cursor;

  if (!type) {
    // 判断是否到期需要新一轮重建
    if (
      state.lastReconcile &&
      Date.now() - state.lastReconcile <= SELF_HEAL_TTL
    ) {
      return { worked: false, done: true };
    }
    type = RECONCILE_TYPES[0];
    cursor = undefined;
  }

  const page = await rebuildIndexPage(kv, type, cursor, SELF_HEAL_PAGE);

  if (page.done) {
    // 当前类型完成，推进到下一个类型
    const idx = RECONCILE_TYPES.indexOf(type);
    const next = RECONCILE_TYPES[idx + 1];
    if (next) {
      await writeIndexState(kv, {
        cursor: { type: next },
      });
      return { worked: true, done: false };
    }
    // 全部完成
    await writeIndexState(kv, { lastReconcile: Date.now() });
    return { worked: true, done: true };
  }

  // 当前类型还有下一页
  await writeIndexState(kv, {
    cursor: { type, cursor: page.cursor },
  });
  return { worked: true, done: false };
}

/**
 * 强制立即全量重建所有类型（手动触发用，可能超出单次
 * subrequest 限制，仅适合小库；大库请用 selfHealStep）。
 */
export async function forceReconcileAll(kv: KVLike): Promise<void> {
  for (const type of RECONCILE_TYPES) {
    await rebuildIndexAll(kv, type);
  }
  await writeIndexState(kv, { lastReconcile: Date.now() });
}

/** 全量重建某一类型的索引（内部翻页直到完成） */
export async function rebuildIndexAll(
  kv: KVLike,
  type: FileType,
  page = 40
): Promise<number> {
  let cursor: string | undefined;
  let processed = 0;
  do {
    const res = await rebuildIndexPage(kv, type, cursor, page);
    processed += res.processed;
    cursor = res.cursor;
  } while (cursor);
  return processed;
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
