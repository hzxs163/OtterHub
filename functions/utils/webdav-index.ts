import { FileMetadata, FileType } from "@shared/types";
import { getContentTypeByExt } from "@utils/file";

/**
 * WebDAV 只读索引（manifest）
 *
 * 背景：Workers 免费版每请求最多 50 个 subrequest，而 KV list 不返回 metadata，
 * 逐个读取文件名/大小会把 2000 个文件的列目录请求撑爆。
 * 因此每个文件类型维护一个 KV 条目，存扁平文件清单：
 *   wd:index:<type> -> [{ key, name, size, mtime, contentType }]
 *
 * 索引在每次写入时增量维护（上传/删除/回收站/改名/Telegram 收录），
 * WebDAV 的 PROPFIND/GET 只读索引，复杂度为 O(1)。
 */

type KVLike = {
  get(key: string): Promise<any>;
  put(key: string, value: any, options?: any): Promise<void>;
  list(options?: any): Promise<any>;
  getWithMetadata<T = unknown>(
    key: string
  ): Promise<{ value: any; metadata: T }>;
};

export type WebdavIndexEntry = {
  key: string;
  name: string;
  size: number;
  mtime: number;
  contentType: string;
};

const INDEX_PREFIX = "wd:index:";

const TYPE_BY_PREFIX: Record<string, FileType> = {
  [FileType.Image]: FileType.Image,
  [FileType.Audio]: FileType.Audio,
  [FileType.Video]: FileType.Video,
  [FileType.Document]: FileType.Document,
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
  if (!isReadable(metadata)) return;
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
    if (!isReadable(metadata)) {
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
