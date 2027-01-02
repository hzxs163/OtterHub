import {
  FileText,
  FileArchive,
  FileSpreadsheet,
  FileCode,
  FileImage,
  FileVideo,
  FileAudio,
  FileBox,
  FileJson,
  FileTerminal,
  FileLock,
  FileDigit,
  type LucideIcon,
} from "lucide-react";

export type FileIconInfo = {
  Icon: LucideIcon;
  color: string;
};

const EXT_MAP: Record<string, FileIconInfo> = {
  // 文档
  pdf: { Icon: FileText, color: "text-red-400" },
  doc: { Icon: FileText, color: "text-blue-400" },
  docx: { Icon: FileText, color: "text-blue-400" },
  txt: { Icon: FileText, color: "text-amber-300" },
  md: { Icon: FileText, color: "text-amber-300" },
  // 表格
  xls: { Icon: FileSpreadsheet, color: "text-green-400" },
  xlsx: { Icon: FileSpreadsheet, color: "text-green-400" },
  csv: { Icon: FileSpreadsheet, color: "text-green-400" },
  // 演示
  ppt: { Icon: FileBox, color: "text-orange-400" },
  pptx: { Icon: FileBox, color: "text-orange-400" },
  // 压缩包
  zip: { Icon: FileArchive, color: "text-yellow-400" },
  rar: { Icon: FileArchive, color: "text-yellow-400" },
  "7z": { Icon: FileArchive, color: "text-yellow-400" },
  tar: { Icon: FileArchive, color: "text-yellow-400" },
  gz: { Icon: FileArchive, color: "text-yellow-400" },
  bz2: { Icon: FileArchive, color: "text-yellow-400" },
  // 代码/数据
  js: { Icon: FileCode, color: "text-yellow-300" },
  jsx: { Icon: FileCode, color: "text-yellow-300" },
  ts: { Icon: FileCode, color: "text-blue-300" },
  tsx: { Icon: FileCode, color: "text-blue-300" },
  json: { Icon: FileJson, color: "text-amber-400" },
  py: { Icon: FileCode, color: "text-green-300" },
  java: { Icon: FileCode, color: "text-orange-300" },
  c: { Icon: FileCode, color: "text-cyan-300" },
  cpp: { Icon: FileCode, color: "text-cyan-300" },
  h: { Icon: FileCode, color: "text-cyan-300" },
  go: { Icon: FileCode, color: "text-cyan-300" },
  rs: { Icon: FileCode, color: "text-orange-400" },
  sh: { Icon: FileTerminal, color: "text-green-400" },
  bat: { Icon: FileTerminal, color: "text-green-400" },
  html: { Icon: FileCode, color: "text-orange-300" },
  css: { Icon: FileCode, color: "text-blue-300" },
  // 可执行/安装
  exe: { Icon: FileBox, color: "text-purple-400" },
  msi: { Icon: FileBox, color: "text-purple-400" },
  apk: { Icon: FileBox, color: "text-purple-400" },
  dmg: { Icon: FileBox, color: "text-purple-400" },
  // 其他
  svg: { Icon: FileImage, color: "text-cyan-300" },
  db: { Icon: FileDigit, color: "text-teal-400" },
  sqlite: { Icon: FileDigit, color: "text-teal-400" },
  log: { Icon: FileText, color: "text-gray-400" },
};

/** 根据扩展名返回区分的文件图标与颜色 */
export function getFileIconInfo(fileName: string): FileIconInfo {
  const base = fileName.split("/").pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  const ext =
    dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";

  return (
    EXT_MAP[ext] || {
      Icon: FileText,
      color: "text-amber-300",
    }
  );
}
