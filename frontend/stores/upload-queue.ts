import { create } from "zustand";
import { FileType, MAX_CHUNK_SIZE } from "@shared/types";
import {
  getUploadChunkProgress,
  uploadChunkInit,
  uploadChunkWithProgress,
  uploadFileWithProgress,
  uploadHiddenFile,
} from "@/lib/api";
import { getFileType, getMissingChunkIndices, processBatch } from "@/lib/utils";
import { extractAudioCover } from "@/lib/utils/audio-cover";
import { nsfwDetector } from "@/lib/nsfw-detector";
import { useGeneralSettingsStore } from "./general-store";
import { useFileDataStore } from "./file";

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

    const key = await uploadChunkInit({
      fileType: task.fileType,
      fileName: task.fileName,
      fileSize: file.size,
      totalChunks,
      coverKey,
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

  const run = async () => {
    if (get().running) return;
    set({ running: true });

    try {
      const { tasks } = get();
      const pending = tasks.filter(
        (t) => t.status === "pending" || t.status === "failed"
      );

      await processBatch(
        pending,
        (task) => runOne(task),
        undefined,
        MAX_CONCURRENCY
      );
    } finally {
      set({ running: false });
    }
  };

  return {
    tasks: [],
    running: false,

    enqueue: (files: File[]) => {
      const tasks = files.map(createTask);
      set((state) => ({ tasks: [...state.tasks, ...tasks] }));
      void get().run();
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
