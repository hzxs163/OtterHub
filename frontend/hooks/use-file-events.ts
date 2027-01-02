"use client";

import { useEffect } from "react";
import { useFileDataStore } from "@/stores/file";
import { API_URL } from "@/lib/api";
import { FileType } from "@shared/types";

const POLL_INTERVAL_MS = 45_000;

async function fetchEventsVersion(): Promise<string | null> {
  try {
    const res = await fetch(`${API_URL}/events/version`, {
      credentials: "include",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.data?.version ?? null;
  } catch {
    return null;
  }
}

/**
 * 监听服务端 SSE 推送，文件变化时自动刷新当前列表。
 *
 * SSE 广播只在单个 isolate 内生效（Workers 多实例时可能收不到），
 * 所以再加一层版本号轮询兜底：版本号变了才刷新，成本很低。
 */
export function useFileEvents() {
  const refreshBucket = useFileDataStore((s) => s.refreshBucket);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!API_URL) return;

    const es = new EventSource(`${API_URL}/events`);

    const onChanged = (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data) as {
          fileType?: string;
        };
        const state = useFileDataStore.getState();
        const type = (data.fileType as FileType) || state.activeType;
        const bucket = state.buckets[type];
        // 刷新第一页（保留已加载的文件数），而不是沿着旧游标继续翻页
        if (type !== state.activeType || bucket.items.length > 0) {
          void refreshBucket(type);
        }
      } catch {
        // 忽略解析失败
      }
    };

    es.addEventListener("files-changed", onChanged);

    let lastVersion: string | null = null;
    void fetchEventsVersion().then((v) => {
      lastVersion = v;
    });
    const pollTimer = setInterval(async () => {
      if (document.visibilityState === "hidden") return;
      const v = await fetchEventsVersion();
      if (!v) return;
      if (lastVersion !== null && v !== lastVersion) {
        const state = useFileDataStore.getState();
        void refreshBucket(state.activeType);
      }
      lastVersion = v;
    }, POLL_INTERVAL_MS);

    return () => {
      clearInterval(pollTimer);
      es.removeEventListener("files-changed", onChanged);
      es.close();
    };
  }, [refreshBucket]);
}
