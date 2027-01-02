import { Music, Video } from "lucide-react";
import { shouldBlur, shouldLoadImage, cn } from "@/lib/utils";
import { getFileUrl } from "@/lib/api";
import { FileTag, FileType } from "@shared/types";
import { FileBadgeIcon } from "./FileBadgeIcon";
import { FileImagePreview } from "../FileImagePreview";
import { ImageLoadMode } from "@/lib/types";
import { useGeneralSettingsStore } from "@/stores/general-store";

export const ICON_DISPLAY_SIZE = "h-18 w-18";

interface FileContentProps {
  fileType: FileType;
  fileKey: string;
  fileName?: string;
  safeMode: boolean;
  canPreview: boolean;
  tags?: FileTag[];
  fileSize?: number;
  imageLoadMode: ImageLoadMode;
  thumbUrl?: string;
  className?: string;
  imgSrc?: string;
  /** 首屏前几张：跳过 lazy 并提高抓取优先级 */
  eager?: boolean;
}

export function FileContent({
  fileType,
  fileKey,
  fileName,
  safeMode,
  canPreview,
  tags,
  fileSize,
  imageLoadMode,
  thumbUrl,
  className,
  imgSrc,
  eager = false,
}: FileContentProps) {
  const dataSaverThreshold = useGeneralSettingsStore(
    (s) => s.dataSaverThreshold
  );
  const blur = shouldBlur({ safeMode, tags });
  const load = shouldLoadImage({
    fileType,
    imageLoadMode,
    fileSize,
    threshold: dataSaverThreshold * 1024 * 1024,
  });

  if (fileType === FileType.Image) {
    return (
      <FileImagePreview
        src={imgSrc || getFileUrl(fileKey)}
        alt={fileKey}
        fileKey={fileKey}
        shouldLoad={load}
        shouldBlur={blur}
        canPreview={canPreview}
        eager={eager}
      />
    );
  }

  if (fileType === FileType.Video) {
    // 如果有缩略图，显示缩略图
    if (thumbUrl) {
      return (
        <img
          src={thumbUrl}
          alt={fileKey}
          loading={eager ? "eager" : "lazy"}
          fetchPriority={eager ? "high" : undefined}
          decoding="async"
          className={cn(
            "w-full h-full object-cover transition-all duration-300",
            blur ? "blur-xl scale-110" : "blur-0 scale-100"
          )}
        />
      );
    }
    return <Video className={`text-purple-300 ${className}`} />;
  }

  if (fileType === FileType.Audio) {
    // 有内嵌封面时显示封面图，否则显示音符图标
    if (thumbUrl) {
      return (
        <img
          src={thumbUrl}
          alt={fileKey}
          loading={eager ? "eager" : "lazy"}
          fetchPriority={eager ? "high" : undefined}
          decoding="async"
          className={cn(
            "w-full h-full object-cover transition-all duration-300",
            blur ? "blur-xl scale-110" : "blur-0 scale-100"
          )}
        />
      );
    }
    return <Music className={`text-emerald-300 ${className}`} />;
  }

  // 文档按扩展名显示彩色徽章
  return <FileBadgeIcon fileName={fileName || fileKey} className={className} />;
}
