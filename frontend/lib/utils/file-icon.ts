export type FileBadgeInfo = {
  label: string;
  color: string;
};

const COLORS = {
  pdf: "#dc2626",
  doc: "#2563eb",
  txt: "#64748b",
  md: "#d97706",
  xls: "#16a34a",
  ppt: "#ea580c",
  zip: "#ca8a04",
  code: "#4f46e5",
  json: "#c026d3",
  sh: "#059669",
  exe: "#9333ea",
  svg: "#0891b2",
  db: "#0d9488",
  log: "#78716c",
} as const;

type Category = keyof typeof COLORS;

/** 扩展名 → 分类；分类决定配色 */
const EXT_CATEGORY: Record<string, Category> = {
  // 文档
  pdf: "pdf",
  doc: "doc",
  docx: "doc",
  rtf: "doc",
  odt: "doc",
  wps: "doc",
  // 纯文本
  txt: "txt",
  text: "txt",
  // Markdown
  md: "md",
  markdown: "md",
  mdown: "md",
  // 表格
  xls: "xls",
  xlsx: "xls",
  csv: "xls",
  ods: "xls",
  et: "xls",
  // 演示
  ppt: "ppt",
  pptx: "ppt",
  odp: "ppt",
  key: "ppt",
  dps: "ppt",
  // 压缩包
  zip: "zip",
  rar: "zip",
  "7z": "zip",
  tar: "zip",
  gz: "zip",
  bz2: "zip",
  xz: "zip",
  tgz: "zip",
  iso: "zip",
  // 代码（标签按真实扩展名显示）
  js: "code",
  jsx: "code",
  mjs: "code",
  cjs: "code",
  ts: "code",
  tsx: "code",
  py: "code",
  java: "code",
  class: "code",
  kt: "code",
  go: "code",
  rs: "code",
  c: "code",
  h: "code",
  cpp: "code",
  cc: "code",
  hpp: "code",
  cs: "code",
  php: "code",
  rb: "code",
  swift: "code",
  scala: "code",
  lua: "code",
  r: "code",
  vue: "code",
  svelte: "code",
  html: "code",
  htm: "code",
  css: "code",
  scss: "code",
  sass: "code",
  less: "code",
  xml: "code",
  yml: "code",
  yaml: "code",
  toml: "code",
  ini: "code",
  conf: "code",
  sql: "code",
  // 脚本
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  bat: "sh",
  cmd: "sh",
  ps1: "sh",
  // JSON
  json: "json",
  jsonc: "json",
  json5: "json",
  // 可执行/安装包
  exe: "exe",
  msi: "exe",
  apk: "exe",
  dmg: "exe",
  deb: "exe",
  rpm: "exe",
  pkg: "exe",
  // 矢量图
  svg: "svg",
  // 数据库
  db: "db",
  sqlite: "db",
  sqlite3: "db",
  mdb: "db",
  accdb: "db",
  // 日志
  log: "log",
};

/** 固定标签的分类（其余按扩展名显示） */
const FIXED_LABEL: Partial<Record<Category, string>> = {
  pdf: "PDF",
  doc: "DOC",
  txt: "TXT",
  md: "MD",
  xls: "XLS",
  ppt: "PPT",
  zip: "ZIP",
  json: "JSON",
  exe: "EXE",
  svg: "SVG",
  db: "DB",
  log: "LOG",
};

function splitExt(fileName: string): string {
  const base = fileName.split("/").pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  return dot > 0 && dot < base.length - 1
    ? base.slice(dot + 1).toLowerCase()
    : "";
}

/** 根据文件名返回徽章图标所需的标签与底色 */
export function getFileBadgeInfo(fileName: string): FileBadgeInfo {
  const ext = splitExt(fileName);
  const cat = EXT_CATEGORY[ext];

  if (!cat) {
    const label = ext ? ext.slice(0, 4).toUpperCase() : "FILE";
    return { label, color: "#64748b" };
  }

  return {
    label: FIXED_LABEL[cat] ?? ext.toUpperCase().slice(0, 5),
    color: COLORS[cat],
  };
}

/** 标签字数越多字号越小，保证放进 32×32 的徽章里 */
export function getBadgeFontSize(label: string): number {
  const len = label.length;
  if (len <= 2) return 13;
  if (len === 3) return 11;
  if (len === 4) return 9.2;
  return 7.6;
}
