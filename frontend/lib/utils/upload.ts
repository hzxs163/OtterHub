/** 计算 Blob 的 SHA-256（十六进制小写） */
export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await blob.arrayBuffer()
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * 更新上传进度
 */
export function updateProgress(
  map: Record<string, number>,
  key: string,
  uploaded: number,
  total: number,
  setProgress: (v: Record<string, number>) => void
) {
  map[key] = Math.round((uploaded / total) * 100);
  setProgress({ ...map });
}

/**
 * 计算需要上传的分片索引
 * @param totalChunks 总分片数
 * @param uploadedIndices 已上传的分片索引列表
 */
export function getMissingChunkIndices(
  totalChunks: number,
  uploadedIndices: number[] = []
): number[] {
  const uploadedSet = new Set(uploadedIndices);
  const result: number[] = [];

  for (let i = 0; i < totalChunks; i++) {
    if (!uploadedSet.has(i)) result.push(i);
  }

  return result;
}
