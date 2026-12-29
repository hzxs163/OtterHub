"use client";

import { useRef, useState } from "react";
import {
  Upload,
  X,
  RotateCcw,
  Loader2,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { useUploadQueueStore } from "@/stores/upload-queue";
import { cn, formatFileSize, scanFiles } from "@/lib/utils";
import { MAX_FILENAME_LENGTH } from "@shared/types";
import { toast } from "sonner";

export function FileUploadZone() {
  const enqueue = useUploadQueueStore((s) => s.enqueue);
  const tasks = useUploadQueueStore((s) => s.tasks);
  const retryTask = useUploadQueueStore((s) => s.retryTask);
  const removeTask = useUploadQueueStore((s) => s.removeTask);
  const clearFinished = useUploadQueueStore((s) => s.clearFinished);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const truncateFileName = (name: string): string => {
    if (name.length <= MAX_FILENAME_LENGTH) return name;
    const extIndex = name.lastIndexOf(".");
    const ext = extIndex !== -1 ? name.substring(extIndex) : "";
    const base = extIndex !== -1 ? name.substring(0, extIndex) : name;
    return base.substring(0, MAX_FILENAME_LENGTH - ext.length) + ext;
  };

  const handleFiles = (files: FileList | File[]) => {
    const fileArray = Array.isArray(files) ? files : Array.from(files);
    if (!fileArray.length) return;

    const processed = fileArray.map((file) =>
      file.name.length > MAX_FILENAME_LENGTH
        ? new File([file], truncateFileName(file.name), {
            type: file.type,
            lastModified: file.lastModified,
          })
        : file
    );

    enqueue(processed);
  };

  const activeCount = tasks.filter(
    (t) =>
      t.status === "pending" ||
      t.status === "uploading" ||
      t.status === "processing"
  ).length;

  return (
    <div className="mb-6">
      <div
        onDrop={async (e) => {
          e.preventDefault();
          setIsDragging(false);

          if (e.dataTransfer.items) {
            const files = await scanFiles(e.dataTransfer.items);
            handleFiles(files);
          } else {
            handleFiles(e.dataTransfer.files);
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onClick={() => fileInputRef.current?.click()}
        className={cn(
          "relative border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-all backdrop-blur-sm bg-glass-bg group",
          isDragging
            ? "border-primary bg-primary/10"
            : "border-glass-border hover:border-primary/50"
        )}
      >
        <Upload
          className={cn(
            "h-8 w-8 mx-auto mb-3 transition-colors",
            isDragging ? "text-primary" : "text-foreground/50"
          )}
        />
        <p
          className={cn(
            "text-sm transition-colors",
            isDragging ? "text-primary font-medium" : "text-foreground/50"
          )}
        >
          {isDragging ? "松开即可上传" : "拖拽文件到这里，或点击选择文件"}
        </p>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          onChange={(e) => e.target.files && handleFiles(e.target.files)}
          className="hidden"
        />
      </div>

      {tasks.length > 0 && (
        <div className="mt-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-foreground/60">
            <span>
              上传队列（{activeCount} 进行中 / {tasks.length} 总计）
            </span>
            <button
              onClick={clearFinished}
              className="hover:text-foreground underline-offset-2 hover:underline"
            >
              清除已完成
            </button>
          </div>

          {tasks.map((task) => (
            <div
              key={task.id}
              className="bg-secondary/30 p-3 rounded-lg border border-glass-border"
            >
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="truncate text-foreground/80">
                  {task.fileName}
                </span>
                <span className="flex items-center gap-2 shrink-0">
                  {task.status === "done" && (
                    <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />
                  )}
                  {task.status === "failed" && (
                    <AlertCircle className="h-3.5 w-3.5 text-red-500" />
                  )}
                  {(task.status === "uploading" ||
                    task.status === "processing" ||
                    task.status === "pending") && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  )}
                  <span>
                    {task.status === "failed"
                      ? "失败"
                      : task.status === "done"
                        ? "完成"
                        : `${task.progress}%`}
                  </span>
                  {(task.status === "failed" || task.status === "done") && (
                    <button
                      onClick={() => removeTask(task.id)}
                      className="text-foreground/40 hover:text-foreground"
                      title="移除"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {task.status === "failed" && (
                    <button
                      onClick={() => retryTask(task.id)}
                      className="text-primary hover:underline"
                      title="重试"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  )}
                </span>
              </div>

              <Progress value={task.progress} className="h-1" />

              {task.status === "failed" && task.error && (
                <p className="text-xs text-red-400 mt-1 truncate">
                  {task.error}
                </p>
              )}
              {task.status === "failed" && (
                <p className="text-xs text-foreground/40 mt-0.5">
                  {formatFileSize(task.fileSize)}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
