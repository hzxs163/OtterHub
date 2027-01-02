import { create } from "zustand";
import { persist } from "zustand/middleware";
import { SortType, SortOrder } from "@/lib/types";
import { useMemo } from "react";
import { useActiveItems, useFileDataStore } from "./data";
import { useFileUIStore } from "./ui";
import { storeKey } from "..";
import { FileTag } from "@shared/types";

let refreshTimer: ReturnType<typeof setTimeout> | undefined;

/** 检索/筛选/排序都在服务端执行：条件变了就回到第一页重新拉取 */
function scheduleServerRefresh(immediate = false) {
  if (typeof window === "undefined") return;
  const run = () => {
    const { activeType, refreshBucket } = useFileDataStore.getState();
    useFileUIStore.getState().setCurrentPage(0);
    void refreshBucket(activeType, false);
  };
  if (refreshTimer) clearTimeout(refreshTimer);
  if (immediate) {
    run();
    return;
  }
  refreshTimer = setTimeout(run, 350);
}

interface FileQueryState {
  searchQuery: string;
  filterLiked: boolean;
  filterTags: FileTag[];
  filterCustomTags: string[];
  filterDateRange: { start?: number; end?: number };
  sortType: SortType;
  sortOrder: SortOrder;

  // Actions
  setSearchQuery: (query: string) => void;
  setFilterLiked: (liked: boolean) => void;
  setFilterTags: (tags: FileTag[]) => void;
  setFilterCustomTags: (tags: string[]) => void;
  setFilterDateRange: (range: { start?: number; end?: number }) => void;
  setSortType: (type: SortType) => void;
  setSortOrder: (order: SortOrder) => void;
  resetFilters: () => void;
}

export const useFileQueryStore = create<FileQueryState>()(
  persist(
    (set) => ({
      searchQuery: "",
      filterLiked: false,
      filterTags: [],
      filterCustomTags: [],
      filterDateRange: {},
      sortType: SortType.UploadedAt,
      sortOrder: SortOrder.Desc,

      setSearchQuery: (query) => {
        set({ searchQuery: query });
        scheduleServerRefresh();
      },

      setFilterLiked: (liked) => {
        set({ filterLiked: liked });
        scheduleServerRefresh(true);
      },

      setFilterTags: (tags) => {
        set({ filterTags: tags });
        scheduleServerRefresh(true);
      },
      setFilterCustomTags: (tags) => {
        set({ filterCustomTags: tags });
        scheduleServerRefresh(true);
      },

      setFilterDateRange: (range) => {
        set({ filterDateRange: range });
        scheduleServerRefresh(true);
      },

      setSortType: (type) => {
        set({ sortType: type });
        scheduleServerRefresh(true);
      },

      setSortOrder: (order) => {
        set({ sortOrder: order });
        scheduleServerRefresh(true);
      },

      resetFilters: () => {
        set({
          filterLiked: false,
          filterTags: [],
          filterCustomTags: [],
          filterDateRange: {},
          searchQuery: "",
        });
        scheduleServerRefresh(true);
      },
    }),
    {
      name: storeKey.FileQuery,
      partialize: (state) => ({
        sortType: state.sortType,
        sortOrder: state.sortOrder,
      }),
    }
  )
);

export const useAvailableTags = () => {
  const items = useActiveItems();
  return useMemo(() => {
    const tags = new Set<FileTag>();
    items.forEach((item) => {
      if (item.metadata?.tags) {
        item.metadata.tags.forEach((tag) => tags.add(tag));
      }
    });
    return Array.from(tags).sort();
  }, [items]);
};

export const useAvailableCustomTags = () => {
  const items = useActiveItems();
  return useMemo(() => {
    const tags = new Set<string>();
    items.forEach((item) => {
      if (item.metadata?.customTags) {
        item.metadata.customTags.forEach((tag) => tags.add(tag));
      }
    });
    return Array.from(tags).sort();
  }, [items]);
};

export const useFilteredFiles = () => {
  const items = useActiveItems();
  // 搜索/筛选/排序已交给服务端（索引查询），前端不再二次过滤，避免漏掉未加载的页
  return items;
};
