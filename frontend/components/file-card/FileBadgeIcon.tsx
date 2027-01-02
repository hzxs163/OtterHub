import { cn } from "@/lib/utils";
import { getFileBadgeInfo, getBadgeFontSize } from "@/lib/utils/file-icon";

interface FileBadgeIconProps {
  fileName: string;
  className?: string;
}

/** 实心彩色徽章 + 扩展名文字，替代通用文件线框图标 */
export function FileBadgeIcon({ fileName, className }: FileBadgeIconProps) {
  const { label, color } = getFileBadgeInfo(fileName);

  return (
    <svg
      viewBox="0 0 32 32"
      className={cn("h-10 w-10 shrink-0", className)}
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="7" fill={color} />
      <text
        x="16"
        y="16.8"
        textAnchor="middle"
        dominantBaseline="middle"
        fontFamily="system-ui, 'Segoe UI', Arial, sans-serif"
        fontWeight="800"
        fontSize={getBadgeFontSize(label)}
        fill="#fff"
        letterSpacing="-0.2"
      >
        {label}
      </text>
    </svg>
  );
}
