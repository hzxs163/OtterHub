import { FileTag, type UploadTagsInput } from "@shared/types";

export function parseUploadTags(
  raw: string | null
): UploadTagsInput | undefined {
  if (raw === null) return undefined;

  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("Invalid tags payload");
  }

  const invalidTag = parsed.find(
    (tag) => !Object.values(FileTag).includes(tag)
  );
  if (invalidTag) {
    throw new Error(`Invalid tag: ${String(invalidTag)}`);
  }

  return parsed as UploadTagsInput;
}

export function normalizeUploadTags(
  tags?: UploadTagsInput,
  options?: { forceNsfw?: boolean; customTags?: string[] }
): { tags: FileTag[]; customTags: string[] } {
  const result = new Set<FileTag>();
  const customResult = new Set<string>();

  for (const tag of tags ?? []) {
    if (Object.values(FileTag).includes(tag)) {
      result.add(tag);
    }
  }

  if (options?.forceNsfw) {
    result.add(FileTag.NSFW);
  }

  for (const tag of options?.customTags ?? []) {
    if (typeof tag === "string" && tag.trim()) {
      customResult.add(tag.trim());
    }
  }

  return { tags: [...result], customTags: [...customResult] };
}

/** @deprecated */
export function normalizeUploadTagsLegacy(
  tags?: UploadTagsInput,
  options?: { forceNsfw?: boolean; customTags?: string[] }
): FileTag[] {
  return normalizeUploadTags(tags, options).tags;
}
