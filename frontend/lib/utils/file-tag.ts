import { FileItem, FileTag } from "@shared/types";

// 标签展示配置
export interface TagDisplayConfig {
  label: string;
  description: string;
  bgColor: string;
  textColor: string;
  borderColor: string;
}

export const TAG_CONFIG: Record<FileTag, TagDisplayConfig> = {
  [FileTag.NSFW]: {
    label: "NSFW",
    description: "敏感内容",
    bgColor: "bg-amber-500/20",
    textColor: "text-amber-700 dark:text-amber-300",
    borderColor: "border-amber-500/50",
  },
  [FileTag.Private]: {
    label: "Private",
    description: "私有文件",
    bgColor: "bg-purple-500/20",
    textColor: "text-purple-700 dark:text-purple-300",
    borderColor: "border-purple-500/50",
  },
  [FileTag.Audio]: {
    label: "Audio",
    description: "音频文件",
    bgColor: "bg-blue-500/20",
    textColor: "text-blue-700 dark:text-blue-300",
    borderColor: "border-blue-500/50",
  },
  [FileTag.Video]: {
    label: "Video",
    description: "视频文件",
    bgColor: "bg-pink-500/20",
    textColor: "text-pink-700 dark:text-pink-300",
    borderColor: "border-pink-500/50",
  },
  [FileTag.Software]: {
    label: "软件",
    description: "软件/安装包",
    bgColor: "bg-emerald-500/20",
    textColor: "text-emerald-700 dark:text-emerald-300",
    borderColor: "border-emerald-500/50",
  },
  [FileTag.Novel]: {
    label: "小说",
    description: "小说/电子书",
    bgColor: "bg-orange-500/20",
    textColor: "text-orange-700 dark:text-orange-300",
    borderColor: "border-orange-500/50",
  },
  [FileTag.MusicSource]: {
    label: "音乐源",
    description: "音乐源",
    bgColor: "bg-indigo-500/20",
    textColor: "text-indigo-700 dark:text-indigo-300",
    borderColor: "border-indigo-500/50",
  },
  [FileTag.VideoSource]: {
    label: "视频源",
    description: "视频源",
    bgColor: "bg-fuchsia-500/20",
    textColor: "text-fuchsia-700 dark:text-fuchsia-300",
    borderColor: "border-fuchsia-500/50",
  },
  [FileTag.Config]: {
    label: "配置文件",
    description: "配置文件",
    bgColor: "bg-gray-500/20",
    textColor: "text-gray-700 dark:text-gray-300",
    borderColor: "border-gray-500/50",
  },
  [FileTag.Code]: {
    label: "Code",
    description: "代码/脚本",
    bgColor: "bg-teal-500/20",
    textColor: "text-teal-700 dark:text-teal-300",
    borderColor: "border-teal-500/50",
  },
  [FileTag.Reference]: {
    label: "Reference",
    description: "参考资料",
    bgColor: "bg-amber-500/20",
    textColor: "text-amber-700 dark:text-amber-300",
    borderColor: "border-amber-500/50",
  },
  [FileTag.Tutorial]: {
    label: "Tutorial",
    description: "教程",
    bgColor: "bg-green-500/20",
    textColor: "text-green-700 dark:text-green-300",
    borderColor: "border-green-500/50",
  },
  [FileTag.Work]: {
    label: "Work",
    description: "工作相关",
    bgColor: "bg-slate-500/20",
    textColor: "text-slate-700 dark:text-slate-300",
    borderColor: "border-slate-500/50",
  },
  [FileTag.Image]: {
    label: "Image",
    description: "图片",
    bgColor: "bg-cyan-500/20",
    textColor: "text-cyan-700 dark:text-cyan-300",
    borderColor: "border-cyan-500/50",
  },
  [FileTag.R18]: {
    label: "R18",
    description: "R18/成人内容",
    bgColor: "bg-red-500/20",
    textColor: "text-red-700 dark:text-red-300",
    borderColor: "border-red-500/50",
  },
};

export enum BatchTagState {
  None = "none",
  Partial = "partial",
  All = "all",
}

export type TagStateMap = Record<FileTag, BatchTagState>;

/**
 * 标签操作意图：用户想做什么
 */
export type TagIntent = "keep" | "add" | "remove";

/**
 * 表驱动的状态跳转规则
 * 格式：NEXT_STATE[original][current] = [nextState]
 */
const NEXT_STATE: Record<
  BatchTagState,
  Record<BatchTagState, BatchTagState[]>
> = {
  // original = none
  [BatchTagState.None]: {
    [BatchTagState.None]: [BatchTagState.All],
    [BatchTagState.All]: [BatchTagState.None],
    [BatchTagState.Partial]: [], // 不会出现
  },

  // original = all
  [BatchTagState.All]: {
    [BatchTagState.All]: [BatchTagState.None],
    [BatchTagState.None]: [BatchTagState.All],
    [BatchTagState.Partial]: [],
  },

  // original = partial
  [BatchTagState.Partial]: {
    [BatchTagState.Partial]: [BatchTagState.All],
    [BatchTagState.All]: [BatchTagState.None],
    [BatchTagState.None]: [BatchTagState.Partial],
  },
};

/**
 * 获取标签操作意图
 * @param current 当前UI状态
 * @param original 原始分布状态
 */
export function getTagIntent(
  current: BatchTagState,
  original: BatchTagState
): TagIntent {
  if (current === original) return "keep";
  if (current === BatchTagState.All) return "add";
  return "remove";
}

/**
 * 计算某一批文件中，各标签的原始分布状态
 */
export function calcOriginalTagStates(files: FileItem[]): TagStateMap {
  const states = Object.fromEntries(
    Object.values(FileTag).map((tag) => [tag, BatchTagState.None])
  ) as TagStateMap;

  if (files.length === 0) return states;

  for (const tag of Object.values(FileTag)) {
    const count = files.filter((f) => f.metadata?.tags?.includes(tag)).length;

    if (count === 0) {
      states[tag] = BatchTagState.None;
    } else if (count === files.length) {
      states[tag] = BatchTagState.All;
    } else {
      states[tag] = BatchTagState.Partial;
    }
  }

  return states;
}

/**
 * 三态切换规则（唯一入口）
 * 使用表驱动的方式实现状态跳转
 */
export function nextTagState(
  current: BatchTagState,
  original: BatchTagState
): BatchTagState {
  const next = NEXT_STATE[original][current];
  return next?.[0] ?? current;
}

/**
 * 计算单个文件的最终标签
 * 基于 intent 语义，更清晰的业务逻辑
 */
export function applyTagStates(
  existing: FileTag[],
  states: TagStateMap,
  original: TagStateMap
): FileTag[] {
  const result = new Set<FileTag>(existing);

  for (const tag of Object.values(FileTag)) {
    const intent = getTagIntent(states[tag], original[tag]);

    if (intent === "add") result.add(tag);
    if (intent === "remove") result.delete(tag);
    // intent === "keep"：什么都不做
  }

  return [...result];
}

/**
 * 是否有任何标签发生了变化
 */
export function hasAnyTagChange(
  states: TagStateMap,
  original: TagStateMap
): boolean {
  return Object.values(FileTag).some(
    (tag) => getTagIntent(states[tag], original[tag]) !== "keep"
  );
}
