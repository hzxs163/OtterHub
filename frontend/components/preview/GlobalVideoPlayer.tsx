"use client";

import { useEffect, useRef, useState } from "react";
import { usePreviewStore } from "@/stores/preview-store";
import { API_URL, getFileUrl, hasSubtitle } from "@/lib/api";
import { Minus, X, Video as VideoIcon, Captions, Cast } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { DraggablePreviewBookmark } from "./DraggablePreviewBookmark";

declare global {
  interface Window {
    cast?: any;
  }
}

const loadCastSdk = () =>
  new Promise<void>((resolve) => {
    if (typeof window === "undefined") return resolve();
    if ((window as any).cast?.framework) return resolve();
    const s = document.createElement("script");
    s.src =
      "https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1";
    s.onload = () => resolve();
    s.onerror = () => resolve();
    document.head.appendChild(s);
  });

export function GlobalVideoPlayer() {
  const { audio, video, text, minimize, maximize, close } = usePreviewStore();
  const activeFile = video?.file;
  const viewState = video?.viewState;

  const videoRef = useRef<HTMLVideoElement>(null);

  // Pause on minimize
  useEffect(() => {
    if (
      viewState === "minimized" &&
      videoRef.current &&
      !videoRef.current.paused
    ) {
      videoRef.current.pause();
    }
  }, [viewState]);

  // 检测同名字幕：字幕地址与开关都按文件名/url 对齐，
  // 换文件时自动失效，不需要在 effect 里同步 setState
  const [subtitleUrl, setSubtitleUrl] = useState<string>();
  const [subtitlesOn, setSubtitlesOn] = useState(false);

  useEffect(() => {
    if (!activeFile) return;
    let cancelled = false;
    hasSubtitle(activeFile.name)
      .then((found) => {
        if (cancelled || !found) return;
        setSubtitleUrl(`${API_URL}/file/${activeFile.name}/subtitle`);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeFile?.name]);

  const activeSubtitleUrl =
    activeFile && subtitleUrl?.includes(`/file/${activeFile.name}/subtitle`)
      ? subtitleUrl
      : undefined;

  const castVideo = async () => {
    if (!activeFile) return;
    try {
      await loadCastSdk();
      const cast = (window as any).cast;
      if (!cast) {
        toast.error("Chromecast SDK 加载失败");
        return;
      }
      const context = cast.framework.CastContext.getInstance();
      context.setOptions({
        receiverApplicationId: cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
        autoJoinPolicy: cast.framework.AutoJoinPolicy.ORIGIN_SCOPED,
      });
      await context.requestSession();
      const mediaInfo = new cast.framework.messages.MediaInformation({
        contentId: getFileUrl(activeFile.name),
        contentType: "video/mp4",
        metadata: new cast.framework.messages.GenericMediaMetadata({
          title: activeFile.metadata?.fileName,
        }),
      });
      const request = new cast.framework.messages.LoadRequest(mediaInfo);
      await context.getPlayerManager().load(request);
      toast.success("已发送到 Chromecast");
    } catch (e: any) {
      toast.error(`投屏失败: ${e?.message || "未知错误"}`);
    }
  };

  if (!activeFile) return null;

  const url = getFileUrl(activeFile.name);
  const poster =
    typeof activeFile.metadata?.thumbUrl === "string" &&
    activeFile.metadata.thumbUrl.length > 0
      ? `${API_URL}${activeFile.metadata.thumbUrl}`
      : undefined;

  return (
    <>
      {/* FULL VIEW OVERLAY */}
      <div
        className={cn(
          "fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm transition-all duration-300",
          viewState === "full"
            ? "opacity-100 pointer-events-auto"
            : "opacity-0 pointer-events-none scale-95"
        )}
        onClick={(e) => {
          if (e.target === e.currentTarget) minimize("video");
        }}
      >
        <div className="relative w-full max-w-5xl aspect-video bg-black rounded-xl shadow-2xl overflow-hidden m-4 group">
          {/* Header Actions (Overlay) */}
          <div className="absolute top-0 left-0 right-0 p-4 bg-linear-to-b from-black/80 to-transparent z-10 flex justify-between items-start opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
            <h3 className="text-white font-medium truncate pr-8 pointer-events-auto max-w-[70%]">
              {activeFile.metadata?.fileName}
            </h3>
            <div className="flex gap-2 pointer-events-auto">
              {activeSubtitleUrl && (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "text-white hover:bg-white/20",
                    subtitlesOn && "text-primary"
                  )}
                  onClick={() => setSubtitlesOn((v) => !v)}
                  title="字幕"
                >
                  <Captions className="h-5 w-5" />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                className="text-white hover:bg-white/20"
                onClick={() => void castVideo()}
                title="投屏到 Chromecast"
              >
                <Cast className="h-5 w-5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="text-white hover:bg-white/20"
                onClick={() => minimize("video")}
                title="最小化"
              >
                <Minus className="h-5 w-5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="text-white hover:bg-white/20"
                onClick={() => close("video")}
                title="关闭"
              >
                <X className="h-5 w-5" />
              </Button>
            </div>
          </div>

          {/* Video Player */}
          <div className="relative w-full h-full">
            <video
              ref={videoRef}
              src={url}
              poster={poster}
              controls
              autoPlay
              playsInline
              className="w-full h-full object-contain outline-none"
            >
              {activeSubtitleUrl && (
                <track
                  kind="subtitles"
                  srcLang="zh"
                  label="字幕"
                  src={activeSubtitleUrl}
                  default={subtitlesOn}
                />
              )}
            </video>
          </div>
        </div>
      </div>

      {/* MINIMIZED BOOKMARK (Right Side) */}
      <DraggablePreviewBookmark
        type="video"
        visible={viewState === "minimized"}
        visibleTypes={[
          ...(audio?.viewState === "minimized" ? ["audio" as const] : []),
          "video",
          ...(text?.viewState === "minimized" ? ["text" as const] : []),
        ]}
        title={activeFile.metadata?.fileName}
        className="relative flex items-center justify-center bg-black/90 backdrop-blur-md border border-r-0 border-white/10 shadow-md rounded-l-full w-11 h-9"
        onActivate={() => maximize("video")}
        onClose={(e) => {
          e.stopPropagation();
          close("video");
        }}
      >
        <div className="z-10 text-white">
          <VideoIcon className="w-5 h-5" />
        </div>
      </DraggablePreviewBookmark>
    </>
  );
}
