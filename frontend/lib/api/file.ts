import { client } from "./client";
import { API_URL, unwrap } from "./config";
import {
  ApiResponse,
  ChunkUploadInitPayload,
  FileTag,
  ListFilesResponse,
  SingleUploadPayload,
} from "@shared/types";
import { ListFilesRequest } from "@/lib/types";

export type UploadProgress = {
  loaded: number;
  total: number;
  percent: number;
};

export type ChunkProcessingProgress = {
  uploadedIndices: number[];
  uploaded: number;
  total: number;
  complete: boolean;
};

function redirectToLoginIfNeeded() {
  if (typeof window === "undefined") return;
  if (window.location.pathname.startsWith("/login")) return;
  const currentUrl = window.location.href;
  const redirectUrl = `/login?redirect=${encodeURIComponent(currentUrl)}`;
  window.location.href = redirectUrl;
}

async function parseApiResponse<T>(raw: string): Promise<T> {
  let body: ApiResponse<T>;
  try {
    body = JSON.parse(raw) as ApiResponse<T>;
  } catch {
    throw new Error(raw || "请求失败");
  }

  if (!body.success) {
    throw new Error(body.message || "请求失败");
  }

  return body.data as T;
}

function xhrPostForm<T>(
  url: string,
  form: FormData,
  onProgress?: (p: UploadProgress) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    xhr.withCredentials = true;

    xhr.upload.onprogress = (e) => {
      if (!onProgress) return;
      const total = e.total || 0;
      const loaded = e.loaded || 0;
      const percent =
        total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
      onProgress({ loaded, total, percent });
    };

    xhr.onload = async () => {
      if (xhr.status === 401) {
        redirectToLoginIfNeeded();
        reject(new Error("Unauthorized"));
        return;
      }

      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(xhr.responseText || `HTTP ${xhr.status}`));
        return;
      }

      try {
        const data = await parseApiResponse<T>(xhr.responseText);
        resolve(data);
      } catch (err) {
        reject(err);
      }
    };

    xhr.onerror = () => reject(new Error("网络错误"));
    xhr.onabort = () => reject(new Error("请求已取消"));

    xhr.send(form);
  });
}

/**
 * 上传文件
 */
export async function uploadFile(file: File, nsfw?: boolean): Promise<string> {
  return unwrap<string>(
    client.upload.$post({
      form: {
        file: file,
        nsfw: nsfw ? "true" : "false",
      },
    })
  );
}

export async function uploadFileWithProgress(
  file: File,
  options: SingleUploadPayload,
  onProgress?: (p: UploadProgress) => void,
  cover?: Blob
): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  form.append("nsfw", options.nsfw ? "true" : "false");
  form.append("tags", JSON.stringify(options.tags ?? []));
  if (options.customTags && options.customTags.length > 0) {
    form.append("customTags", JSON.stringify(options.customTags));
  }
  if (cover) {
    form.append("cover", cover, "cover.jpg");
  }

  const url = `${API_URL}/upload`;
  return xhrPostForm<string>(url, form, onProgress);
}

/**
 * 初始化分片上传
 */
export async function uploadChunkInit(
  payload: ChunkUploadInitPayload
): Promise<string> {
  return unwrap<string>(
    client.upload.chunk.init.$post({
      json: payload,
    })
  );
}

/**
 * 上传分片
 */
export async function uploadChunk(
  key: string,
  chunkIndex: number,
  chunkFile: File | Blob
): Promise<string> {
  const res = await unwrap<string | number>( // API might return number or string for data? Check type.
    client.upload.chunk.$post({
      form: {
        key,
        chunkIndex: chunkIndex.toString(),
        chunkFile: chunkFile,
      },
    })
  );
  return res.toString();
}

export async function uploadChunkWithProgress(
  key: string,
  chunkIndex: number,
  chunkFile: File | Blob,
  onProgress?: (p: UploadProgress) => void
): Promise<string> {
  const form = new FormData();
  form.append("key", key);
  form.append("chunkIndex", chunkIndex.toString());
  form.append("chunkFile", chunkFile);

  const url = `${API_URL}/upload/chunk`;
  const res = await xhrPostForm<string | number>(url, form, onProgress);
  return res.toString();
}

export async function getUploadChunkProgress(
  key: string
): Promise<ChunkProcessingProgress> {
  return unwrap<ChunkProcessingProgress>(
    client.upload.chunk.progress.$get({
      query: { key },
    })
  );
}

/**
 * 获取文件列表（索引模式：直接带 metadata，避免逐个读取 KV）
 */
export async function getFileList(
  params?: ListFilesRequest
): Promise<ListFilesResponse> {
  const query: Record<string, string> = {
    index: "1",
    ...(params
      ? Object.fromEntries(
          Object.entries(params).filter(([, v]) => v !== undefined)
        )
      : {}),
  };

  return unwrap<ListFilesResponse>(
    client.file.list.$get({
      query: query,
    })
  );
}

/**
 * 获取文件预览/下载 URL
 */
export function getFileUrl(key: string): string {
  return `${API_URL}/file/${key}`;
}

export function getFileDownloadUrl(key: string): string {
  return `${API_URL}/file/${key}/download`;
}

/**
 * 获取回收站文件 URL
 */
export function getTrashFileUrl(key: string): string {
  return `${API_URL}/trash/${key}`;
}

/**
 * 彻底删除文件
 * 分片多的大文件服务端一次删不完，会返回 pendingChunks，这里继续调直到删完。
 */
export async function deleteFile(key: string): Promise<boolean> {
  for (let round = 0; round < 10; round++) {
    const res = await client.file[":key"].$delete({
      param: { key },
    });

    if (!res.ok) {
      return false;
    }

    const data = await res.json();
    if (!data.success) return false;
    const payload = data.data as { pendingChunks?: number } | undefined;
    if (!payload?.pendingChunks) return true;
  }
  return false;
}

/**
 * 移动文件到回收站
 */
export async function moveToTrash(key: string): Promise<boolean> {
  const res = await client.trash[":key"].move.$post({
    param: { key },
  });

  if (!res.ok) {
    return false;
  }

  const data = await res.json();
  return data.success;
}

/**
 * 清空回收站（服务端按索引分批硬删除）
 * 服务端每批受 subrequest 预算限制，返回 nextCursor 时继续调，直到删完。
 */
export async function emptyTrash(
  onProgress?: (deleted: number) => void
): Promise<{
  deleted: number;
  failed: string[];
}> {
  let cursor: string | undefined;
  let deleted = 0;
  const failed: string[] = [];

  for (;;) {
    const res = await client.trash.empty.$post({
      query: cursor ? { cursor } : {},
    });
    if (!res.ok) {
      throw new Error(await res.text());
    }
    const data = await unwrap<{
      deleted: number;
      failed: string[];
      nextCursor?: string | null;
    }>(res);
    deleted += data.deleted;
    failed.push(...data.failed);
    onProgress?.(deleted);
    if (!data.nextCursor) break;
    cursor = data.nextCursor;
  }

  return { deleted, failed };
}

/**
 * 从回收站恢复文件
 */
export async function restoreFile(key: string): Promise<boolean> {
  const res = await client.trash[":key"].restore.$post({
    param: { key },
  });

  if (!res.ok) {
    return false;
  }

  const data = await res.json();
  return data.success;
}

/**
 * 切换收藏状态
 */
export async function toggleLike(key: string): Promise<boolean> {
  const res = await client.file[":key"]["toggle-like"].$post({
    param: { key },
  });

  if (!res.ok) {
    return false;
  }

  const data = await res.json();
  return data.success;
}

/**
 * 编辑文件元数据
 */
export async function editMetadata(
  key: string,
  updates: {
    fileName?: string;
    tags?: FileTag[];
    customTags?: string[];
    desc?: string;
  }
): Promise<{ metadata: any }> {
  const data = await unwrap<any>(
    client.file[":key"].meta.$patch({
      param: { key },
      json: updates,
    })
  );
  return { metadata: data };
}

/**
 * AI分析图片生成描述，blob 为前端已压缩的图片
 */
export async function analyzeImage(
  key: string,
  blob: Blob
): Promise<{ desc: string }> {
  const formData = new FormData();
  formData.append("image", blob, "image.jpg");
  const res = await fetch(
    `${API_URL}/file/${encodeURIComponent(key)}/analyze`,
    {
      method: "POST",
      body: formData,
      credentials: "include",
    }
  );
  return unwrap<{ desc: string }>(res);
}

/**
 * 检查视频是否存在同名字幕
 */
export async function hasSubtitle(key: string): Promise<boolean> {
  return unwrap<{ hasSubtitle: boolean }>(
    client.file[":key"].subtitle["has-subtitle"].$get({
      param: { key },
    })
  ).then((d) => d.hasSubtitle);
}

/**
 * 清空 HTTP 响应缓存
 */
export async function clearCache(): Promise<number> {
  return unwrap<number>(client.cache.clear.$post());
}

/**
 *保存在线编辑的文本内容，返回新文件 key。
 */
export async function saveFile(key: string, content: string): Promise<string> {
  const res = await fetch(`${API_URL}/file/${encodeURIComponent(key)}/save`, {
    method: "POST",
    body: content,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
    credentials: "include",
  });
  const data = await unwrap<{ key: string }>(res);
  return data.key;
}

/**
 * 上传隐藏文件（如音频内嵌封面），不进文件列表。
 * 返回文件 key。
 */
export async function uploadHiddenFile(
  file: Blob,
  fileName: string
): Promise<string> {
  const form = new FormData();
  form.append("file", file, fileName);
  form.append("nsfw", "false");
  form.append("hidden", "true");
  const res = await fetch(`${API_URL}/upload`, {
    method: "POST",
    body: form,
    credentials: "include",
  });
  return unwrap<string>(res);
}
