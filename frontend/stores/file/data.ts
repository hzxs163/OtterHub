import { create } from "zustand";
import { persist } from "zustand/middleware";
import { ListFilesRequest, ViewMode } from "@/lib/types";
import { getFileList } from "@/lib/api";
import { getFileTypeFromKey } from "@/lib/utils/file";
import { useFileUIStore } from "./ui";
import { useFileQueryStore } from "./query";
import {
  FileItem,
  FileMetadata,
  trashPrefix,
  FileType,
  TRASH_EXPIRATION_TTL,
} from "@shared/types";
import { storeKey } from "..";

type FileBucket = {
  items: FileItem[];
  cursor?: string;
  hasMore: boolean;
  loading: boolean;
  error: boolean;
  /** 索引模式下服务端过滤后的总数（普通列表无此值，前端回退到已加载条数） */
  total?: number;
};

// 每个桶的请求序号：重置后旧请求返回时直接丢弃，避免乱序覆盖
const bucketSeq: Partial<Record<FileType, number>> = {};

const MAX_SERVER_LIMIT = 1000;

/**
 * 切换文件类型时顺手换成该类型更合适的视图：图片走瀑布、文档走列表。
 * 类型偏好要排在瀑布兜底前面，否则从图片的瀑布切到文档会先被退回网格。
 */
function preferredViewMode(type: FileType, current: ViewMode): ViewMode {
  if (type === FileType.Image) return ViewMode.Masonry;
  if (type === FileType.Document) return ViewMode.List;
  // 瀑布只给图片用（切换按钮也只在图片下显示），其余类型离开图片时退回网格
  return current === ViewMode.Masonry ? ViewMode.Grid : current;
}

/**
 * 按文件名合并本地和服务端文件列表
 */
function mergeByName(local: FileItem[], remote: FileItem[]): FileItem[] {
  const map = new Map<string, FileItem>();
  for (const item of local) map.set(item.name, item);
  for (const item of remote) map.set(item.name, item);
  return Array.from(map.values());
}

function hasActiveQuery(): boolean {
  const q = useFileQueryStore.getState();
  return Boolean(
    q.searchQuery.trim() ||
    q.filterLiked ||
    q.filterTags.length > 0 ||
    q.filterCustomTags.length > 0 ||
    q.filterDateRange.start ||
    q.filterDateRange.end
  );
}

function buildListParams(
  type: FileType,
  limit: number,
  cursor?: string
): ListFilesRequest {
  const {
    searchQuery,
    filterLiked,
    filterTags,
    filterCustomTags,
    filterDateRange,
    sortType,
    sortOrder,
  } = useFileQueryStore.getState();

  const params: ListFilesRequest = {
    fileType: type,
    limit: String(limit),
    sortType,
    sortOrder,
  };
  const keyword = searchQuery.trim();
  if (keyword) params.search = keyword;
  if (filterLiked) params.liked = "1";
  if (filterTags.length > 0) params.tags = filterTags.join(",");
  if (filterCustomTags.length > 0)
    params.customTags = filterCustomTags.join(",");
  if (filterDateRange.start) params.dateStart = String(filterDateRange.start);
  if (filterDateRange.end) params.dateEnd = String(filterDateRange.end);
  if (cursor) params.cursor = cursor;
  return params;
}

interface FileDataState {
  activeType: FileType;
  buckets: Record<FileType, FileBucket>;

  // actions
  setActiveType: (type: FileType) => Promise<void>;
  fetchNextPage: () => Promise<void>;
  fetchBucket: (
    type: FileType,
    options?: { reset?: boolean; limit?: number }
  ) => Promise<void>;
  /** 丢弃游标回到第一页重新拉取（条件变化 / 收到服务端变更推送时用） */
  refreshBucket: (type: FileType, keepCount?: boolean) => Promise<void>;

  addFileLocal: (file: FileItem, fileType: FileType) => void;
  deleteFilesLocal: (names: string[]) => void;
  deleteFilesLocalByType: (names: string[], type: FileType) => void;
  moveToTrashLocal: (file: FileItem) => Promise<void>;
  restoreFromTrashLocal: (file: FileItem) => Promise<void>;
  updateFileMetadata: (name: string, metadata: FileMetadata) => void;
}

const emptyBucket = (): FileBucket => ({
  items: [],
  cursor: undefined,
  hasMore: true,
  loading: false,
  error: false,
  total: undefined,
});

export const useFileDataStore = create<FileDataState>()(
  persist(
    (set, get) => ({
      activeType: FileType.Image,
      buckets: {
        [FileType.Image]: emptyBucket(),
        [FileType.Audio]: emptyBucket(),
        [FileType.Video]: emptyBucket(),
        [FileType.Document]: emptyBucket(),
        [FileType.Trash]: emptyBucket(),
      },

      setActiveType: async (type) => {
        const ui = useFileUIStore.getState();
        const preferred = preferredViewMode(type, ui.viewMode);
        if (preferred !== ui.viewMode) ui.setViewMode(preferred);
        set({ activeType: type });

        const bucket = get().buckets[type];
        // 有搜索/筛选条件时旧数据是按旧条件拉的，切过去要重拉
        if (bucket.cursor === undefined && bucket.items.length === 0) {
          await get().fetchNextPage();
        } else if (hasActiveQuery()) {
          await get().refreshBucket(type, false);
        }
      },

      fetchNextPage: async () => {
        const { activeType } = get();
        await get().fetchBucket(activeType);
      },

      refreshBucket: async (
        type: FileType,
        keepCount = true
      ): Promise<void> => {
        const bucket = get().buckets[type];
        const itemsPerPage = useFileUIStore.getState().itemsPerPage;
        const limit = keepCount
          ? Math.min(
              Math.max(itemsPerPage, bucket.items.length),
              MAX_SERVER_LIMIT
            )
          : itemsPerPage;
        return get().fetchBucket(type, { reset: true, limit });
      },

      fetchBucket: async (
        type: FileType,
        options?: { reset?: boolean; limit?: number }
      ): Promise<void> => {
        const reset = options?.reset ?? false;
        const bucket = get().buckets[type];

        if (!reset && (bucket.loading || !bucket.hasMore)) return;

        const mySeq = (bucketSeq[type] ?? 0) + 1;
        bucketSeq[type] = mySeq;

        set((state) => ({
          buckets: {
            ...state.buckets,
            [type]: {
              ...state.buckets[type],
              loading: true,
              error: false,
              ...(reset ? { items: [], cursor: undefined, hasMore: true } : {}),
            },
          },
        }));

        try {
          const itemsPerPage = useFileUIStore.getState().itemsPerPage;
          const limit =
            options?.limit ??
            (reset ? Math.min(itemsPerPage, MAX_SERVER_LIMIT) : itemsPerPage);
          const cursor = reset ? undefined : bucket.cursor;
          const params = buildListParams(type, limit, cursor);

          const data = await getFileList(params);

          if (bucketSeq[type] !== mySeq) return; // 已被更新的请求取代

          set((state) => {
            const prev = state.buckets[type];
            return {
              buckets: {
                ...state.buckets,
                [type]: {
                  items: reset ? data.keys : mergeByName(prev.items, data.keys),
                  cursor: data.cursor,
                  hasMore: !data.list_complete,
                  loading: false,
                  error: false,
                  total: data.total,
                },
              },
            };
          });
        } catch (error) {
          if (bucketSeq[type] !== mySeq) return;
          console.error(`Failed to fetch bucket ${type}:`, error);
          set((state) => ({
            buckets: {
              ...state.buckets,
              [type]: { ...state.buckets[type], loading: false, error: true },
            },
          }));
        }
      },

      addFileLocal: (file, fileType) => {
        set((state) => {
          const bucket = state.buckets[fileType];
          const baseTotal = bucket.total ?? bucket.items.length;
          return {
            buckets: {
              ...state.buckets,
              [fileType]: {
                ...bucket,
                items: [...bucket.items, file],
                total: baseTotal + 1,
              },
            },
          };
        });
        // 有筛选条件时新文件可能不满足条件，交给服务端说了算
        if (hasActiveQuery()) {
          void get().refreshBucket(fileType, false);
        }
      },

      moveToTrashLocal: async (file: FileItem) => {
        const fileType = getFileTypeFromKey(file.name);
        get().deleteFilesLocalByType([file.name], fileType);
        file.name = trashPrefix + file.name;
        // expiration 为绝对时间戳（秒），与后端的 metadata.expiration 保持一致
        const expiration = Math.floor(Date.now() / 1000) + TRASH_EXPIRATION_TTL;
        file.expiration = expiration;
        if (file.metadata) file.metadata.expiration = expiration;
        get().addFileLocal(file, FileType.Trash);
      },

      restoreFromTrashLocal: async (file: FileItem) => {
        const originalKey = file.name.startsWith(trashPrefix)
          ? file.name.slice(trashPrefix.length)
          : file.name;
        const originalType = getFileTypeFromKey(originalKey);
        get().deleteFilesLocalByType([file.name], FileType.Trash);
        file.name = originalKey;
        delete file.expiration;
        if (file.metadata) delete file.metadata.expiration;
        get().addFileLocal(file, originalType);
      },

      deleteFilesLocal: (names: string[]) =>
        set((state) => {
          // 1. 更新 buckets
          const newBuckets = Object.entries(state.buckets).reduce(
            (acc, [type, bucket]) => {
              const removed = bucket.items.filter((item) =>
                names.includes(item.name)
              ).length;
              acc[type as FileType] = {
                ...bucket,
                items: bucket.items.filter(
                  (item) => !names.includes(item.name)
                ),
                total:
                  bucket.total !== undefined
                    ? Math.max(0, bucket.total - removed)
                    : bucket.total,
              };
              return acc;
            },
            {} as Record<FileType, FileBucket>
          );

          // 2. 同步清理 selection
          const { selectedKeys } = useFileUIStore.getState();
          const newSelectedKeys = Object.entries(selectedKeys).reduce(
            (acc, [type, keys]) => {
              acc[type as FileType] = keys.filter(
                (key) => !names.includes(key)
              );
              return acc;
            },
            {} as Record<FileType, string[]>
          );
          useFileUIStore.setState({ selectedKeys: newSelectedKeys });

          return { buckets: newBuckets };
        }),

      deleteFilesLocalByType: (names: string[], type: FileType) =>
        set((state) => {
          // 1. 更新指定类型的 bucket
          const bucket = state.buckets[type];
          const removed = bucket.items.filter((item) =>
            names.includes(item.name)
          ).length;
          const newBuckets = {
            ...state.buckets,
            [type]: {
              ...bucket,
              items: bucket.items.filter((item) => !names.includes(item.name)),
              total:
                bucket.total !== undefined
                  ? Math.max(0, bucket.total - removed)
                  : bucket.total,
            },
          };

          // 2. 同步清理该类型的 selection
          const { selectedKeys } = useFileUIStore.getState();
          const currentSelection = selectedKeys[type] || [];
          const newSelectedKeys = {
            ...selectedKeys,
            [type]: currentSelection.filter((key) => !names.includes(key)),
          };
          useFileUIStore.setState({ selectedKeys: newSelectedKeys });

          // 3. 有筛选条件时删掉条目后空出的位置补不回来，交给服务端重拉
          if (hasActiveQuery()) {
            void get().refreshBucket(type, false);
          }

          return { buckets: newBuckets };
        }),

      updateFileMetadata: (name, metadata) =>
        set((state) => {
          const newBuckets = Object.entries(state.buckets).reduce(
            (acc, [type, bucket]) => {
              acc[type as FileType] = {
                ...bucket,
                items: bucket.items.map((item) =>
                  item.name === name ? { ...item, metadata } : item
                ),
              };
              return acc;
            },
            {} as Record<FileType, FileBucket>
          );
          return { buckets: newBuckets };
        }),
    }),
    {
      name: storeKey.FileData,
      partialize: (state) => ({
        activeType: state.activeType,
      }),
    }
  )
);

export const useActiveBucket = () =>
  useFileDataStore((s) => s.buckets[s.activeType]);

export const useActiveItems = () =>
  useFileDataStore((s) => s.buckets[s.activeType].items);

export const useBucketItems = (type: FileType) =>
  useFileDataStore((s) => s.buckets[type].items);

/** 获取所有 buckets（用于跨类型操作） */
export const useFileBuckets = () => useFileDataStore((s) => s.buckets);
