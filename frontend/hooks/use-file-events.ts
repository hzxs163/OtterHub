"use client";

import { useEffect } from "react";
import { useFileDataStore } from "@/stores/file";
import { API_URL } from "@/lib/api";
import { FileType } from "@shared/types";

/**
 * 监听服务端 SSE 推送，文件变化时自动刷新当前列表。
 *
 * 后端在上传 / Telegram 收录 / 删除 / 回收站操作后广播
 * files-changed 事件；本 hook 收到后刷新对应类型的 bucket。
 */
export function useFileEvents() {
  const fetchBucket = useFileDataStore((s) => s.fetchBucket);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!API_URL) return;

    const es = new EventSource(`${API_URL}/events`);

    const onChanged = (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data) as {
          fileType?: string;
        };
        const type =
          (data.fileType as FileType) || useFileDataStore.getState().activeType;
        void fetchBucket(type);
      } catch {
        // 忽略解析失败
      }
    };

    es.addEventListener("files-changed", onChanged);
    // EventSource 断开后会自动重连

    return () => {
      es.removeEventListener("files-changed", onChanged);
      es.close();
    };
  }, [fetchBucket]);
}
