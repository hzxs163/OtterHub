/**
 * 轻量 SSE 广播（进程内）。
 *
 * 用于文件变化实时推送：上传 / 收录 / 删除 / 回收站操作后，
 * 通知所有打开的网页刷新当前列表。
 *
 * 注意：Workers 多个 isolate 之间不共享内存，因此广播只覆盖
 * 当前 isolate 连接的客户端。个人自用场景下通常只有一个
 * isolate 在服务，可满足需求。
 */

type SseStream = {
  controller: ReadableStreamDefaultController;
};

const streams = new Set<SseStream>();

const encoder = new TextEncoder();

export function registerSse(
  controller: ReadableStreamDefaultController
): () => void {
  const entry = { controller };
  streams.add(entry);
  return () => streams.delete(entry);
}

/**
 * 向所有客户端广播一个事件。
 * @param event 事件名（如 files-changed）
 * @param data  载荷
 */
export function broadcastSse(
  event: string,
  data: Record<string, unknown>
): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const bytes = encoder.encode(payload);
  for (const s of streams) {
    try {
      s.controller.enqueue(bytes);
    } catch {
      // 客户端已断开，忽略
    }
  }
}

/** 文件列表变化广播 */
export function broadcastFilesChanged(
  fileType?: string,
  reason?: string
): void {
  broadcastSse("files-changed", { fileType, reason });
}
