import { create } from "zustand";
import { FileType, MAX_CHUNK_SIZE } from "@shared/types";
import {
  getUploadChunkProgress,
  uploadChunkInit,
  uploadChunkWithProgress,
  uploadFileWithProgress,
  uploadHiddenFile,
} from "@/lib/api";
import {
  getFileType,
  getMissingChunkIndices,
  processBatch,
  sha256Hex,
} from "@/lib/utils";
import { extractAudioCover } from "@/lib/utils/audio-cover";
import { nsfwDetector } from "@/lib/nsfw-detector";
import { useGeneralSettingsStore } from "./general-store";
import { useFileDataStore } from "./file";
import { toast } from "sonner";

// 与 frontend/lib/types/const.ts 保持一致（MAX_CONCURRENCY）
const MAX_CONCURRENCY = 3;

export type UploadTaskStatus =
  | "pending"
  | "uploading"
  | "processing"
  | "done"
  | "failed";

export type UploadTask = {
  id: string;
  file: File;
  fileName: string;
  fileSize: number;
  fileType: FileType;
  isChunked: boolean;
  totalChunks: number;
  status: UploadTaskStatus;
  progress: number; // 0-100
  error?: string;
  key?: string;
  uploadedAt?: number;
};

interface UploadQueueState {
  tasks: UploadTask[];
  running: boolean;

  enqueue: (files: File[]) => void;
  removeTask: (id: string) => void;
  retryTask: (id: string) => void;
  clearFinished: () => void;
  run: () => Promise<void>;
}

let taskSeq = 0;

const nextTaskId = () => `task_${Date.now()}_${taskSeq++}`;

const createTask = (file: File): UploadTask => ({
  id: nextTaskId(),
  file,
  fileName: file.name,
  fileSize: file.size,
  fileType: getFileType(file.type, file.name),
  isChunked: file.size > MAX_CHUNK_SIZE,
  totalChunks: Math.ceil(file.size / MAX_CHUNK_SIZE),
  status: "pending",
  progress: 0,
});

export const useUploadQueueStore = create<UploadQueueState>()((set, get) => {
  const updateTask = (id: string, patch: Partial<UploadTask>) => {
    set((state) => ({
      tasks: state.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
  };

  const uploadNormal = async (task: UploadTask) => {
    const { nsfwDetection, defaultUploadTags, defaultCustomTags } =
      useGeneralSettingsStore.getState();

    updateTask(task.id, { status: "uploading", progress: 0 });

    const isUnsafe = nsfwDetection
      ? await nsfwDetector.isUnsafeImg(task.file)
      : false;

    // 音频：尝试提取内嵌封面，一并上传
    let cover: Blob | undefined;
    if (task.fileType === FileType.Audio) {
      try {
        cover = (await extractAudioCover(task.file)) ?? undefined;
      } catch {
        cover = undefined;
      }
    }

    const key = await uploadFileWithProgress(
      task.file,
      {
        nsfw: isUnsafe,
        tags: defaultUploadTags,
        customTags: defaultCustomTags,
      },
      (p) => updateTask(task.id, { progress: p.percent }),
      cover
    );

    updateTask(task.id, {
      status: "done",
      progress: 100,
      key,
      uploadedAt: Date.now(),
    });
  };

  const uploadChunked = async (task: UploadTask) => {
    updateTask(task.id, { status: "uploading", progress: 0 });

    const file = task.file;
    const totalChunks = Math.ceil(file.size / MAX_CHUNK_SIZE);

    // 音频：提取内嵌封面，先单独上传为隐藏图片
    let coverKey: string | undefined;
    if (task.fileType === FileType.Audio) {
      try {
        const cover = await extractAudioCover(file);
        if (cover) {
          coverKey = await uploadHiddenFile(
            cover,
            `${task.fileName}_cover.jpg`
          );
        }
      } catch {
        coverKey = undefined;
      }
    }

    const firstChunkHash = await sha256Hex(
      file.slice(0, Math.min(file.size, MAX_CHUNK_SIZE))
    ).catch(() => undefined);

    const key = await uploadChunkInit({
      fileType: task.fileType,
      fileName: task.fileName,
      fileSize: file.size,
      totalChunks,
      coverKey,
      firstChunkHash,
    });

    updateTask(task.id, { key });

    const missing = getMissingChunkIndices(totalChunks);
    const uploadedBytesByChunk = new Map<number, number>();
    let uploadedBytesTotal = 0;

    const uploadOne = async (idx: number) => {
      const start = idx * MAX_CHUNK_SIZE;
      const end = Math.min(start + MAX_CHUNK_SIZE, file.size);
      const chunk = file.slice(start, end);
      const chunkSize = end - start;

      await uploadChunkWithProgress(key, idx, chunk, (p) => {
        const loaded = Math.min(p.loaded, chunkSize);
        const prev = uploadedBytesByChunk.get(idx) || 0;
        if (loaded === prev) return;

        uploadedBytesByChunk.set(idx, loaded);
        uploadedBytesTotal += loaded - prev;

        updateTask(task.id, {
          progress: Math.min(
            99,
            Math.round((uploadedBytesTotal / file.size) * 100)
          ),
        });
      });

      const prev = uploadedBytesByChunk.get(idx) || 0;
      if (prev < chunkSize) {
        uploadedBytesByChunk.set(idx, chunkSize);
        uploadedBytesTotal += chunkSize - prev;
      }

      updateTask(task.id, {
        progress: Math.min(
          99,
          Math.round((uploadedBytesTotal / file.size) * 100)
        ),
      });
    };

    await processBatch(missing, uploadOne, undefined, MAX_CONCURRENCY);

    // 等待后端合并完成
    updateTask(task.id, { status: "processing" });

    const maxWaitMs = Math.max(5 * 60 * 1000, totalChunks * 90 * 1000);
    const startAt = Date.now();

    while (Date.now() - startAt < maxWaitMs) {
      const progress = await getUploadChunkProgress(key);
      updateTask(task.id, {
        progress:
          progress.total > 0
            ? Math.min(
                99,
                Math.round((progress.uploaded / progress.total) * 100)
              )
            : 0,
      });

      if (progress.complete) {
        updateTask(task.id, {
          status: "done",
          progress: 100,
          uploadedAt: Date.now(),
        });
        return;
      }

      await new Promise((r) => setTimeout(r, 1200));
    }

    throw new Error("后端处理超时，请稍后刷新页面查看结果");
  };

  const runOne = async (task: UploadTask) => {
    try {
      if (task.isChunked) {
        await uploadChunked(task);
      } else {
        await uploadNormal(task);
      }

      // 成功后同步到本地列表
      if (task.key) {
        useFileDataStore.getState().addFileLocal(
          {
            name: task.key,
            metadata: {
              fileName: task.fileName,
              fileSize: task.fileSize,
              uploadedAt: Date.now(),
              liked: false,
              tags: [],
            },
          },
          task.fileType
        );
      }
    } catch (error: any) {
      updateTask(task.id, {
        status: "failed",
        error: error?.message || "上传失败",
      });
    }
  };

  // running 期间新入队的任务会被「收尾再检查」捞起来继续跑，
  // 否则 enqueue 里调 run() 会直接 return，新任务一直卡在 pending
  let rerunRequested = false;

  const run = async () => {
    if (get().running) {
      rerunRequested = true;
      return;
    }
    set({ running: true });

    try {
      for (;;) {
        rerunRequested = false;
        const pending = get().tasks.filter((t) => t.status === "pending");
        if (pending.length === 0) {
          if (rerunRequested) continue;
          break;
        }

        await processBatch(
          pending,
          (task) => runOne(task),
          undefined,
          MAX_CONCURRENCY
        );

        // 本轮期间又有新任务入队就再跑一轮，否则退出
        if (rerunRequested) continue;
        const stillPending = get().tasks.some((t) => t.status === "pending");
        if (!stillPending) break;
      }
    } finally {
      set({ running: false });
      // 极端情况下（finally 期间又入队）兜底再触发一次
      if (rerunRequested && get().tasks.some((t) => t.status === "pending")) {
        void get().run();
      }
    }
  };

  /**
   * 匿名去重：同名 + 同大小 + 内容（≤1MB 全量，更大则比首 1MB）哈希一致 → 跳过。
   * 同名但内容不同仍允许上传（服务端会给新 key，不会覆盖）。
   */
  const filterDuplicates = async (files: File[]) => {
    const buckets = useFileDataStore.getState().buckets;
    const byName = new Map<string, Array<{ size: number; key: string }>>();
    for (const bucket of Object.values(buckets)) {
      for (const item of bucket.items) {
        const n = item.metadata?.fileName;
        if (!n) continue;
        const list = byName.get(n) ?? [];
        list.push({ size: item.metadata?.fileSize ?? 0, key: item.name });
        byName.set(n, list);
      }
    }

    const hashHex = async (buf: ArrayBuffer) => {
      const digest = await crypto.subtle.digest("SHA-256", buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    };

    const accepted: File[] = [];
    const skipped: File[] = [];

    for (const file of files) {
      const candidates = (byName.get(file.name) ?? []).filter(
        (c) => c.size === file.size
      );
      let duplicate = false;
      if (candidates.length > 0) {
        const probe = Math.min(file.size, 1024 * 1024);
        const localHex = await hashHex(
          await file.slice(0, probe).arrayBuffer()
        );
        for (const c of candidates) {
          try {
            const res = await fetch(`/file/${encodeURIComponent(c.key)}`, {
              credentials: "include",
              headers: { Range: `bytes=0-${probe - 1}` },
            });
            if (!res.ok) continue;
            const remoteHex = await hashHex(await res.arrayBuffer());
            if (remoteHex === localHex) {
              duplicate = true;
              break;
            }
          } catch {
            // 比对失败按不重复处理
          }
        }
      }
      if (duplicate) skipped.push(file);
      else accepted.push(file);
    }
    return { accepted, skipped };
  };

  return {
    tasks: [],
    running: false,

    enqueue: (files: File[]) => {
      void (async () => {
        const { accepted, skipped } = await filterDuplicates(files);
        if (skipped.length > 0) {
          toast.warning(
            `跳过 ${skipped.length} 个重复文件：${skipped
              .slice(0, 3)
              .map((f) => f.name)
              .join("、")}${skipped.length > 3 ? " 等" : ""}`
          );
        }
        if (accepted.length === 0) return;
        const tasks = accepted.map(createTask);
        set((state) => ({ tasks: [...state.tasks, ...tasks] }));
        void get().run();
      })();
    },

    removeTask: (id) => {
      set((state) => ({
        tasks: state.tasks.filter((t) => t.id !== id),
      }));
    },

    retryTask: (id) => {
      updateTask(id, { status: "pending", progress: 0, error: undefined });
      void get().run();
    },

    clearFinished: () => {
      set((state) => ({
        tasks: state.tasks.filter(
          (t) =>
            t.status === "pending" ||
            t.status === "uploading" ||
            t.status === "processing"
        ),
      }));
    },

    run,
  };
});
