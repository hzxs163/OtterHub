"use client";

import { useEffect, useState } from "react";
import { Trash2, Loader2, RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { FileType } from "@shared/types";
import { TrashFileCard } from "@/components/trash/TrashFileCard";
import { deleteFile, emptyTrash, restoreFile } from "@/lib/api";
import { toast } from "sonner";
import { useFileDataStore, useFileUIStore } from "@/stores/file";
import { confirmDialog } from "@/stores/confirm-store";
import { processBatch } from "@/lib/utils";

interface TrashSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function TrashSheet({ open, onOpenChange }: TrashSheetProps) {
  const {
    buckets,
    fetchBucket,
    restoreFromTrashLocal,
    deleteFilesLocalByType,
  } = useFileDataStore();
  const { selectedKeys, clearSelection } = useFileUIStore();
  const [isBatchProcessing, setIsBatchProcessing] = useState(false);

  const trashBucket = buckets[FileType.Trash];
  const isEmpty = trashBucket.items.length === 0;
  const selectedTrashKeys = selectedKeys[FileType.Trash] || [];
  const hasSelection = selectedTrashKeys.length > 0;

  useEffect(() => {
    if (open && trashBucket.items.length === 0 && trashBucket.hasMore) {
      fetchBucket(FileType.Trash);
    }
  }, [open, fetchBucket, trashBucket.items.length, trashBucket.hasMore]);

  // 当 Sheet 关闭时清除选中
  useEffect(() => {
    if (!open) {
      clearSelection(FileType.Trash);
    }
  }, [open, clearSelection]);

  const handleLoadMore = () => {
    fetchBucket(FileType.Trash);
  };

  const handleBatchRestore = async () => {
    if (
      !(await confirmDialog({
        title: `确定还原选中的 ${selectedTrashKeys.length} 个文件？`,
        confirmText: "还原",
      }))
    )
      return;

    setIsBatchProcessing(true);
    const toastId = toast.loading(
      `正在还原 ${selectedTrashKeys.length} 个文件...`
    );

    try {
      const selectedItems = trashBucket.items.filter((item) =>
        selectedTrashKeys.includes(item.name)
      );

      await processBatch(
        selectedItems,
        async (item) => {
          await restoreFile(item.name);
          restoreFromTrashLocal(item);
        },
        (current, total) => {
          toast.loading(`正在还原 ${current}/${total} 个文件...`, {
            id: toastId,
          });
        },
        10
      );

      clearSelection(FileType.Trash);

      toast.success(`已还原 ${selectedTrashKeys.length} 个文件`, {
        id: toastId,
      });
    } catch (_error) {
      toast.error("批量还原失败", { id: toastId });
    } finally {
      setIsBatchProcessing(false);
    }
  };

  const handleBatchDelete = async () => {
    if (
      !(await confirmDialog({
        title: `确定永久删除选中的 ${selectedTrashKeys.length} 个文件？`,
        description: "此操作不可恢复！",
        confirmText: "永久删除",
        tone: "danger",
      }))
    )
      return;

    setIsBatchProcessing(true);
    const toastId = toast.loading(
      `正在删除 ${selectedTrashKeys.length} 个文件...`
    );

    try {
      const selectedItems = trashBucket.items.filter((item) =>
        selectedTrashKeys.includes(item.name)
      );

      await processBatch(
        selectedItems,
        async (item) => {
          await deleteFile(item.name);
          deleteFilesLocalByType([item.name], FileType.Trash);
        },
        (current, total) => {
          toast.loading(`正在删除 ${current}/${total} 个文件...`, {
            id: toastId,
          });
        },
        10
      );

      clearSelection(FileType.Trash);
      toast.success(`已永久删除 ${selectedTrashKeys.length} 个文件`, {
        id: toastId,
      });
    } catch (_error) {
      toast.error("批量删除失败", { id: toastId });
    } finally {
      setIsBatchProcessing(false);
    }
  };

  const handleEmptyTrash = async () => {
    if (isEmpty) return;
    if (
      !(await confirmDialog({
        title: "确定清空回收站吗？",
        description: "所有文件将被永久删除且无法恢复！",
        confirmText: "清空",
        tone: "danger",
      }))
    )
      return;

    setIsBatchProcessing(true);
    const toastId = toast.loading("正在清空回收站...");

    try {
      const result = await emptyTrash((deleted) => {
        toast.loading(`正在清空回收站... 已删除 ${deleted} 个`, {
          id: toastId,
        });
      });
      useFileDataStore.setState((state) => ({
        buckets: {
          ...state.buckets,
          [FileType.Trash]: {
            ...state.buckets[FileType.Trash],
            items: [],
            cursor: undefined,
            hasMore: true,
            total: 0,
          },
        },
      }));
      clearSelection(FileType.Trash);

      if (result.failed.length > 0) {
        toast.error(
          `已删除 ${result.deleted} 个，${result.failed.length} 个删除失败`,
          { id: toastId }
        );
        await fetchBucket(FileType.Trash);
      } else {
        toast.success(`回收站已清空（共 ${result.deleted} 个）`, {
          id: toastId,
        });
      }
    } catch (_error) {
      toast.error("清空回收站失败", { id: toastId });
    } finally {
      setIsBatchProcessing(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:w-[540px] flex flex-col p-0 bg-background/95 backdrop-blur-xl border-l border-border">
        <SheetHeader className="px-6 py-4 border-b border-border">
          <SheetTitle className="flex items-center gap-2">回收站</SheetTitle>
          <SheetDescription className="text-sm text-foreground/80">
            文件将于 30 天后永久删除。{" "}
            {!isEmpty && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleEmptyTrash}
                disabled={isBatchProcessing}
                className="text-red-500 hover:text-red-600 hover:bg-red-50 border-red-200"
              >
                {isBatchProcessing ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-1" />
                ) : (
                  <Trash2 className="h-4 w-4 mr-1" />
                )}
                清空回收站
              </Button>
            )}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto min-h-0 px-3">
          {isEmpty && !trashBucket.loading ? (
            <div className="h-full flex flex-col items-center justify-center text-foreground/80 gap-2 min-h-[300px]">
              <Trash2 className="h-12 w-12 opacity-20" />
              <p>回收站为空</p>
            </div>
          ) : (
            <div className="space-y-1">
              {trashBucket.items.map((file) => (
                <TrashFileCard key={file.name} file={file} />
              ))}

              {trashBucket.loading && (
                <div className="flex justify-center py-4">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              )}

              {!trashBucket.loading && trashBucket.hasMore && (
                <div className="flex justify-center pt-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleLoadMore}
                    className="text-foreground/60 hover:text-foreground"
                  >
                    加载更多
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Batch Operations Footer */}
        {hasSelection && (
          <div className="absolute bottom-0 left-0 right-0 p-4 border-t border-border bg-background/95 backdrop-blur-xl flex items-center justify-between animate-in slide-in-from-bottom-5">
            <div className="text-sm font-medium">
              已选 {selectedTrashKeys.length} 项
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handleBatchRestore}
                disabled={isBatchProcessing}
                className="gap-1 text-green-600 hover:text-green-700 hover:bg-green-50"
              >
                {isBatchProcessing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCcw className="h-4 w-4" />
                )}
                还原
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={handleBatchDelete}
                disabled={isBatchProcessing}
                className="gap-1"
              >
                {isBatchProcessing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4" />
                )}
                删除
              </Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
