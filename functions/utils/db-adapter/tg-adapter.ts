import { BaseAdapter } from "./base-adapter";
import {
  getTextFromCache,
  putTextToCache,
  FILE_CACHE_MAX_AGE,
} from "@utils/cache";
import { failResponse } from "@utils/response";
import { encodeContentDisposition } from "../common";
import { buildKeyId, getFileIdFromKey, getContentTypeByExt } from "../file";

import {
  FileMetadata,
  ApiResponse,
  Chunk,
  FileType,
  GeneralSettings,
} from "@shared/types";
import {
  extractKeyFromTrash,
  parseRangeHeader,
  sortChunksAndCalculateSize,
  validateChunksForMerge,
} from "./shared-utils";
import {
  deleteTelegramMessage,
  getTgFileId,
  getTgImageVariantIds,
  getTgFileSize,
  getVideoThumbId,
  getAudioThumbId,
  resolveFileDescriptor,
  buildTgApiUrl,
  buildTgFileUrl,
  getTgFilePath,
  processGifFile,
} from "./tg-tools";

import { MAX_CHUNK_SIZE } from "@shared/types";
import { analyzeImageAndEnrich, isSupportedImage } from "../ai/image-analysis";
import { kvGetJSON } from "@utils/kv";
import { CF } from "types";

// Telegram存储适配器实现
export class TGAdapter extends BaseAdapter {
  constructor(env: any, kvName: string) {
    super(env, kvName);
  }

  private async getCachedTgFilePath(
    fileId: string,
    forceRefresh: boolean = false
  ): Promise<string | null> {
    const kv = this.env[this.kvName];
    if (!forceRefresh) {
      try {
        const cachedPath = await getTextFromCache(kv, "tgpath", fileId);
        if (cachedPath) {
          return cachedPath;
        }
      } catch (error) {
        console.warn(
          `[TGAdapter] Cache read failed for fileId: ${fileId}`,
          error
        );
      }
    }

    const filePath = await getTgFilePath(fileId, this.env.TG_BOT_TOKEN);
    if (!filePath) return null;

    try {
      await putTextToCache(kv, "tgpath", fileId, filePath, 3300);
    } catch (error) {
      console.warn(
        `[TGAdapter] Cache write failed for fileId: ${fileId}`,
        error
      );
    }

    return filePath;
  }

  async uploadFile(
    file: File | Blob | Uint8Array,
    metadata: FileMetadata,
    waitUntil?: (p: Promise<any>) => void
  ): Promise<{ key: string }> {
    if (metadata.fileSize > MAX_CHUNK_SIZE) {
      throw new Error(`File size exceeds ${MAX_CHUNK_SIZE}MB`);
    }

    const { fileName } = metadata;

    // 如果不是 File 实例，将其转换为 File
    let finalFile: File;
    if (file instanceof File) {
      finalFile = file;
    } else {
      const extension = fileName.split(".").pop()?.toLowerCase() || "";
      const contentType = getContentTypeByExt(extension);
      finalFile = new File([file as unknown as BlobPart], fileName, {
        type: contentType,
      });
    }

    const { file: processedFile, fileName: processedFileName } =
      await processGifFile(finalFile, fileName);

    const { apiEndpoint, field, fileType, ext } = resolveFileDescriptor(
      processedFile,
      processedFileName
    );

    const formData = new FormData();
    formData.append("chat_id", this.env.TG_CHAT_ID);
    formData.append(field, processedFile);

    const result = await this.sendToTelegram(formData, apiEndpoint);
    if (!result.success) {
      throw new Error(result.message);
    }

    const imageVariantIds =
      fileType === FileType.Image
        ? getTgImageVariantIds(result.data)
        : { fileId: null, previewFileId: null };

    const tgFileId = imageVariantIds.fileId ?? getTgFileId(result.data);
    if (!tgFileId) {
      throw new Error("Failed to extract Telegram file_id");
    }

    // 记录 TG 消息定位信息，用于真正删除频道消息
    // Bot API 返回结构为 { ok, result: { message_id, ... } }
    metadata.messageId =
      result.data?.result?.message_id ?? result.data?.message_id ?? undefined;
    metadata.chatId = this.env.TG_CHAT_ID;

    // 使用 Telegram 返回的实际文件大小（sendPhoto 会压缩图片）
    const actualFileSize = getTgFileSize(result.data);
    if (actualFileSize !== undefined) {
      metadata.fileSize = actualFileSize;
    }

    // 图片和视频都尽量复用 Telegram 返回的小图能力
    if (fileType === FileType.Image && imageVariantIds.previewFileId) {
      metadata.thumbUrl = `/file/${imageVariantIds.previewFileId}/thumb`;
    }
    if (fileType === FileType.Video) {
      const thumbFileId = getVideoThumbId(result.data);
      if (thumbFileId) {
        metadata.thumbUrl = `/file/${thumbFileId}/thumb`;
      }
    }
    // 音频带内嵌封面时，Telegram 会返回 audio.thumbnail
    if (fileType === FileType.Audio) {
      const thumbFileId = getAudioThumbId(result.data);
      if (thumbFileId) {
        metadata.thumbUrl = `/file/${thumbFileId}/thumb`;
      }
    }

    const key = buildKeyId(fileType, tgFileId, ext);

    const kv = this.env[this.kvName];
    if (kv) {
      await kv.put(key, "", { metadata });
    }

    // 图片上传成功后根据全局设置决定是否异步触发 AI 分析，优先使用 Telegram 返回的小图
    if (
      kv &&
      fileType === FileType.Image &&
      isSupportedImage(processedFile.type, processedFileName)
    ) {
      let enableImageAnalysis = true;
      try {
        const settings = await kvGetJSON<Partial<GeneralSettings>>(
          kv,
          CF.SETTINGS_KEY,
          {
            enableImageAnalysis: true,
          }
        );
        enableImageAnalysis = settings.enableImageAnalysis !== false;
      } catch (err) {
        console.warn(
          "[AI] Failed to read image analysis setting, using default enabled:",
          err
        );
      }

      if (enableImageAnalysis) {
        const enrichTask = analyzeImageAndEnrich(
          this.env,
          kv,
          key,
          processedFile,
          {
            previewFileId: imageVariantIds.previewFileId,
            tgFileId: tgFileId,
          }
        );
        if (waitUntil) {
          waitUntil(enrichTask);
        } else {
          enrichTask.catch((err) =>
            console.warn("[AI] Background enrich failed:", err)
          );
        }
      }
    }

    return { key };
  }

  async uploadStream(
    stream: ReadableStream,
    metadata: FileMetadata,
    waitUntil?: (p: Promise<any>) => void,
    mimeType?: string
  ): Promise<{ key: string }> {
    // Telegram 不支持流式上传，需要转为 Blob
    const response = new Response(stream);
    const blob = await response.blob();
    // 如果提供了 mimeType，创建带类型的 Blob
    const typedBlob = mimeType ? new Blob([blob], { type: mimeType }) : blob;
    return this.uploadFile(typedBlob, metadata, waitUntil);
  }

  /**
   * 上传分片到 Telegram 存储
   * 由基类的 consumeChunk 模板方法调用
   * 复用 sendToTelegram 的重试/退避/FloodWait 处理
   */
  protected async uploadToTarget(
    chunkFile: File | Blob | Uint8Array,
    parentKey: string,
    chunkIndex: number,
    fileName?: string
  ): Promise<{ chunkId: string; thumbUrl?: string; messageId?: number }> {
    const formData = new FormData();
    formData.append("chat_id", this.env.TG_CHAT_ID);

    // 确保是 File 实例以便带有文件名
    let fileToUpload: File;
    if (chunkIndex === 0 && fileName) {
      // 如果是第一个分片且有文件名，使用原文件名以帮助Telegram识别文件类型（如视频）
      const blob =
        chunkFile instanceof File
          ? chunkFile
          : new Blob([chunkFile as unknown as BlobPart]);
      const type = chunkFile instanceof File ? chunkFile.type : undefined;
      fileToUpload = new File([blob], fileName, { type });
    } else if (chunkFile instanceof File) {
      fileToUpload = chunkFile;
    } else {
      fileToUpload = new File(
        [chunkFile as unknown as BlobPart],
        `part-${chunkIndex}`
      );
    }

    formData.append("document", fileToUpload);

    const result = await this.sendToTelegram(formData, "sendDocument");
    if (!result.success) {
      throw new Error(`Chunk ${chunkIndex} upload failed: ${result.message}`);
    }

    const chunkId = result.data?.result?.document?.file_id;
    if (!chunkId) {
      throw new Error(`Chunk ${chunkIndex} upload failed: missing file_id`);
    }

    let thumbUrl: string | undefined;

    // 尝试获取缩略图
    if (chunkIndex === 0) {
      const thumbFileId = getVideoThumbId(result.data);
      if (thumbFileId) {
        thumbUrl = `/file/${thumbFileId}/thumb`;
      }
    }

    const messageId =
      typeof result.data?.result?.message_id === "number"
        ? result.data.result.message_id
        : undefined;

    return { chunkId, thumbUrl, messageId };
  }

  async get(key: string, req?: Request): Promise<Response> {
    const { fileId, isChunk } = getFileIdFromKey(key);
    const kv = this.env[this.kvName];
    // 优先获取 Metadata 判断文件类型
    const { value, metadata } = await kv.getWithMetadata(key);

    if (!metadata) {
      return failResponse(`Metadata not found for key: ${key}`, 404);
    }

    // 检查是否为分片合并文件（依据 metadata.chunkInfo）
    if (metadata.chunkInfo && isChunk) {
      return await this.getMergedFile(key, req, metadata, value);
    }

    return await this.getSingleFile(key, req, metadata);
  }

  /**
   * 获取单个文件
   */
  private async getSingleFile(
    key: string,
    req: Request | undefined,
    metadata: FileMetadata
  ): Promise<Response> {
    try {
      const { fileId } = getFileIdFromKey(key);
      const ext = key.substring(key.lastIndexOf(".") + 1);
      const contentType = getContentTypeByExt(ext);

      let filePath = await this.getCachedTgFilePath(fileId);
      if (!filePath) {
        return failResponse(`File not found for key: ${key}`, 404);
      }

      const headers = new Headers();
      headers.set("Content-Type", contentType);
      headers.set(
        "Content-Disposition",
        encodeContentDisposition(metadata.fileName)
      );
      headers.set("Cache-Control", `public, max-age=${FILE_CACHE_MAX_AGE}`);
      headers.set("Accept-Ranges", "bytes");

      const range = req?.headers.get("Range") || null;

      const fetchFromTg = async (currentFilePath: string) => {
        const tgUrl = buildTgFileUrl(this.env.TG_BOT_TOKEN, currentFilePath);
        return range
          ? fetch(tgUrl, { headers: { Range: range } })
          : fetch(tgUrl);
      };

      let tgResp = await fetchFromTg(filePath);

      // Telegram 链接有效期 1 小时，如遇 401/404 错误则强制刷新缓存并重试一次
      if (tgResp.status === 401 || tgResp.status === 404) {
        console.log(
          `[TGAdapter] TG URL expired or invalid (Status: ${tgResp.status}). Retrying for key: ${key}`
        );
        filePath = await this.getCachedTgFilePath(fileId, true);
        if (!filePath) {
          return failResponse(
            `File not found for key: ${key} after retry`,
            404
          );
        }
        tgResp = await fetchFromTg(filePath);
      }

      if (range) {
        const contentRange = tgResp.headers.get("Content-Range");
        const contentLength = tgResp.headers.get("Content-Length");

        if (contentRange) headers.set("Content-Range", contentRange);
        if (contentLength) headers.set("Content-Length", contentLength);

        return new Response(tgResp.body, {
          status: tgResp.status,
          headers,
        });
      }

      const contentLength = tgResp.headers.get("Content-Length");
      if (contentLength) headers.set("Content-Length", contentLength);

      return new Response(tgResp.body, { status: tgResp.status, headers });
    } catch (error) {
      return failResponse(`File not found for key: ${key}`, 404);
    }
  }

  /**
   * 合并分片文件
   */
  private async getMergedFile(
    key: string,
    req: Request | undefined,
    metadata: FileMetadata,
    value: string | ReadableStream | ArrayBuffer | null
  ): Promise<Response> {
    const ext = key.substring(key.lastIndexOf(".") + 1);
    const contentType = getContentTypeByExt(ext);

    if (!metadata.chunkInfo) {
      return failResponse("Invalid metadata: not a chunked file", 400);
    }

    // 解析 chunks
    let chunks: Chunk[] = [];
    try {
      if (value) {
        chunks = JSON.parse(value as string);
      }
    } catch (e) {
      console.error(`[TGAdapter] Failed to parse chunks for ${key}:`, e);
      return failResponse("Failed to parse chunks metadata", 500);
    }

    // 验证分片完整性
    const validation = validateChunksForMerge(chunks, metadata.chunkInfo.total);
    if (!validation.valid) {
      console.error(`[getMergedFile] ${validation.reason}`);
      return failResponse(validation.reason || "Invalid metadata", 425);
    }

    // 排序并计算总大小
    const { sortedChunks, totalSize } = sortChunksAndCalculateSize(chunks);

    // 解析 Range 请求
    const rangeResult = parseRangeHeader(
      req?.headers.get("Range") || null,
      totalSize
    );

    // 计算实际响应的字节范围
    const start = rangeResult ? rangeResult.start : 0;
    const end = rangeResult ? rangeResult.end : totalSize - 1;

    // 准备上下文
    const botToken = this.env.TG_BOT_TOKEN;
    const getFilePath = (fileId: string, forceRefresh = false) =>
      this.getCachedTgFilePath(fileId, forceRefresh);

    // 创建连续流
    const stream = new ReadableStream({
      async start(controller) {
        try {
          let currentOffset = 0;
          let fetchPromise: Promise<Response> | null = null;
          let nextChunkIdx = -1;

          // 找到起始分片索引
          let startChunkIdx = 0;
          for (let i = 0; i < sortedChunks.length; i++) {
            const chunk = sortedChunks[i];
            const chunkEnd = currentOffset + chunk.size;
            if (chunkEnd > start) {
              startChunkIdx = i;
              break;
            }
            currentOffset += chunk.size;
          }

          // 预读取第一个分片
          if (startChunkIdx < sortedChunks.length) {
            nextChunkIdx = startChunkIdx;
          }

          // 循环处理分片
          for (let i = startChunkIdx; i < sortedChunks.length; i++) {
            const chunk = sortedChunks[i];
            const chunkStart = currentOffset;
            const chunkEnd = currentOffset + chunk.size;

            // 如果当前分片已经超出请求范围，停止
            if (chunkStart > end) break;

            // 触发当前分片的请求（如果还没触发）
            // 或者如果已经有预读取的 promise，使用它
            let response: Response;

            // 预读取逻辑：始终保持 fetchPromise 是下一个要处理的请求
            // 在处理当前分片的同时，启动下一个分片的请求
            const fetchChunk = async (c: Chunk, forceRefresh = false) => {
              const filePath = await getFilePath(c.file_id, forceRefresh);
              if (!filePath) throw new Error(`Missing chunk ${c.idx}`);
              const url = buildTgFileUrl(botToken, filePath);

              // 计算该分片内的请求范围，并转换为相对于该分片的 Range
              const reqStart = Math.max(chunkStart, start);
              const reqEnd = Math.min(chunkEnd, end + 1);
              const relativeStart = reqStart - chunkStart;
              const relativeEnd = reqEnd - chunkStart;

              // 始终使用 Range 请求以减少带宽消耗 (TG API range 包含边界值)
              const headers: HeadersInit = {
                Range: `bytes=${relativeStart}-${relativeEnd - 1}`,
              };

              return fetch(url, { headers });
            };

            if (!fetchPromise) {
              fetchPromise = fetchChunk(chunk);
            }

            response = await fetchPromise;
            fetchPromise = null; // 消费掉

            // Telegram 链接有效期 1 小时，如遇 401/404 错误则强制刷新缓存并重试一次
            if (response.status === 401 || response.status === 404) {
              console.log(
                `[TGAdapter] Chunk ${chunk.idx} URL expired (Status: ${response.status}). Retrying...`
              );
              response = await fetchChunk(chunk, true);
            }

            // 立即启动下一个分片的预读取
            if (i + 1 < sortedChunks.length) {
              const nextChunk = sortedChunks[i + 1];
              const nextChunkStart = chunkEnd;
              // 仅当下一个分片在请求范围内时才预读
              if (nextChunkStart <= end) {
                fetchPromise = fetchChunk(nextChunk);
              }
            }

            if (!response.ok || !response.body) {
              throw new Error(`Failed to fetch chunk ${chunk.idx}`);
            }

            // 流式传输当前分片数据
            const reader = response.body.getReader();
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              controller.enqueue(value);
            }

            currentOffset += chunk.size;
          }

          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });

    const hasRange = Boolean(req?.headers.get("Range"));

    return new Response(stream, {
      status: hasRange ? 206 : 200,
      headers: {
        "Content-Type": contentType,
        ...(hasRange
          ? { "Content-Range": `bytes ${start}-${end}/${totalSize}` }
          : {}),
        "Content-Length": String(end - start + 1),
        "Content-Disposition": encodeContentDisposition(metadata.fileName),
        "Cache-Control": `public, max-age=${FILE_CACHE_MAX_AGE}`,
        "Accept-Ranges": "bytes",
      },
    });
  }

  async delete(
    key: string,
    options?: { maxChunks?: number }
  ): Promise<{
    isDeleted: boolean;
    tgDeleted?: boolean;
    pendingChunks?: number;
  }> {
    try {
      // 先删除 Telegram 频道里的消息，真正释放存储；
      // 失败不阻塞 KV 清理（下次删除会重试）。
      const { isChunk } = getFileIdFromKey(key);
      const kv = this.env[this.kvName];
      const { metadata, value } = await kv.getWithMetadata(key);

      const chatId = metadata?.chatId ?? this.env.TG_CHAT_ID;
      let tgDeleted = false;

      if (metadata?.chunkInfo && isChunk) {
        // 分片文件：逐个删除分片消息
        let chunks: Chunk[] = [];
        try {
          if (value) chunks = JSON.parse(value as string);
        } catch (e) {
          console.error(`[delete] Failed to parse chunks for ${key}:`, e);
        }

        // 限量删除：一次请求的 subrequest 有上限（免费版 50），
        // 分片多的大文件本次只删前 maxChunks 片，剩余分片写回 KV 下次继续。
        // 尝试过的分片无论 Telegram 删除成败都从列表移除（与整文件删除一致，
        // 失败不重试，避免单个坏消息把清理卡死）。
        const limit = options?.maxChunks ?? chunks.length;
        if (chunks.length > limit) {
          const remaining: Chunk[] = [];
          for (let i = 0; i < chunks.length; i++) {
            if (i < limit) {
              await deleteTelegramMessage(
                this.env.TG_BOT_TOKEN,
                chatId,
                chunks[i].messageId
              );
            } else {
              remaining.push(chunks[i]);
            }
          }
          // 保留原有过期时间（回收站条目按 expiration 自动过期）
          const putOptions: { metadata: any; expiration?: number } = {
            metadata,
          };
          if (typeof metadata?.expiration === "number") {
            putOptions.expiration = metadata.expiration;
          }
          await kv.put(key, JSON.stringify(remaining), putOptions);
          return { isDeleted: false, pendingChunks: remaining.length };
        }

        tgDeleted = true;
        for (const chunk of chunks) {
          if (
            !(await deleteTelegramMessage(
              this.env.TG_BOT_TOKEN,
              chatId,
              chunk.messageId
            ))
          ) {
            tgDeleted = false;
          }
        }
      } else if (metadata?.messageId) {
        tgDeleted = await deleteTelegramMessage(
          this.env.TG_BOT_TOKEN,
          chatId,
          metadata.messageId
        );
      } else {
        console.warn(
          `[delete] No messageId stored for ${key}; TG message cannot be deleted`
        );
      }

      // Telegram API不支持直接删除文件
      // 只从KV存储中删除文件信息
      await kv.delete(key);

      return { isDeleted: true, tgDeleted };
    } catch (error) {
      return { isDeleted: false };
    }
  }

  // https://core.telegram.org/bots/api#sending-files
  private async sendToTelegram(
    formData: FormData,
    apiEndpoint: string,
    retryCount = 3
  ): Promise<ApiResponse<any>> {
    const apiUrl = buildTgApiUrl(this.env.TG_BOT_TOKEN, apiEndpoint);

    try {
      const response = await fetch(apiUrl, { method: "POST", body: formData });
      const responseData = await response.json();

      if (response.ok) {
        return { success: true, data: responseData };
      }

      const attempt = 3 - retryCount;
      const backoffMs = Math.min(30000, Math.pow(2, attempt) * 1000);
      const retryAfterSec =
        typeof responseData?.parameters?.retry_after === "number"
          ? responseData.parameters.retry_after
          : undefined;
      const waitMs =
        retryAfterSec !== undefined
          ? Math.max(backoffMs, retryAfterSec * 1000)
          : backoffMs;

      // 所有类型的文件上传失败都重试
      if (retryCount > 0) {
        // 图片类型特殊处理：转为文档方式重试
        if (apiEndpoint === "sendPhoto") {
          const newFormData = new FormData();
          newFormData.append("chat_id", formData.get("chat_id") as string);
          newFormData.append("document", formData.get("photo") as File);
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          return await this.sendToTelegram(
            newFormData,
            "sendDocument",
            retryCount - 1
          );
        }
        // 其他类型直接重试
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        return await this.sendToTelegram(formData, apiEndpoint, retryCount - 1);
      }

      return {
        success: false,
        message: `Upload to Telegram failed: ${
          responseData.description || "Unknown error"
        }`,
      };
    } catch (error: any) {
      if (retryCount > 0) {
        const attempt = 3 - retryCount;
        const backoffMs = Math.min(30000, Math.pow(2, attempt) * 1000);
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        return await this.sendToTelegram(formData, apiEndpoint, retryCount - 1);
      }
      return {
        success: false,
        message: `Network error occurred: ${
          error.message || "Unknown network error"
        }`,
      };
    }
  }
}
