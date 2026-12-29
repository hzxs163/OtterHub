"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import {
  History,
  RefreshCw,
  Trash2,
  Upload,
  Download,
  XCircle,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useTransferHistoryStore } from "@/stores/transfer-history";
import { formatTime } from "@/lib/utils";
import { TransferRecord, TransferStatus, TransferType } from "@shared/types";
import { cn } from "@/lib/utils";

const TYPE_META: Record<
  TransferType,
  { label: string; icon: typeof Upload; color: string }
> = {
  [TransferType.Upload]: {
    label: "上传",
    icon: Upload,
    color: "text-green-500",
  },
  [TransferType.Download]: {
    label: "下载",
    icon: Download,
    color: "text-sky-500",
  },
  [TransferType.Delete]: {
    label: "删除",
    icon: XCircle,
    color: "text-rose-500",
  },
};

function TransferRow({ record }: { record: TransferRecord }) {
  const meta = TYPE_META[record.type] ?? TYPE_META[TransferType.Upload];
  const Icon = meta.icon;
  const failed = record.status === TransferStatus.Failed;

  return (
    <div className="flex items-center gap-3 py-2 border-b border-border/30 last:border-0">
      <div
        className={cn(
          "p-1.5 rounded-lg bg-muted/50 shrink-0",
          failed && "opacity-50"
        )}
      >
        <Icon className={cn("h-4 w-4", meta.color)} />
      </div>

      <div className="min-w-0 flex-1">
        <p className="text-sm truncate">{record.fileName || record.key}</p>
        <p className="text-xs text-foreground/40 truncate">
          {record.key}
          {record.message ? ` · ${record.message}` : ""}
        </p>
      </div>

      <div className="text-right shrink-0">
        <p className="text-xs text-foreground/60">
          {formatTime(record.createdAt)}
        </p>
        <p
          className={cn(
            "text-xs",
            failed ? "text-rose-400" : "text-foreground/40"
          )}
        >
          {failed ? "失败" : "成功"}
        </p>
      </div>
    </div>
  );
}

export function TransferHistoryTab() {
  const { records, loading, loaded, load, clear } = useTransferHistoryStore();

  useEffect(() => {
    if (!loaded) {
      void load();
    }
  }, [loaded, load]);

  const handleClear = async () => {
    await clear();
    toast.success("传输记录已清空");
  };

  return (
    <Card className="border border-border/40 shadow-sm bg-muted/10 backdrop-blur-sm rounded-2xl overflow-hidden">
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-primary" />
          <CardTitle className="text-base">传输记录</CardTitle>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            刷新
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleClear}
            disabled={records.length === 0}
          >
            <Trash2 className="h-4 w-4" />
            清空
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <CardDescription className="mb-3">
          记录最近的上传 / 下载 / 删除操作（最多保留 {200} 条）
        </CardDescription>

        {loading && records.length === 0 ? (
          <div className="flex items-center justify-center py-8 text-foreground/40 text-sm">
            <Loader2 className="h-4 w-4 animate-spin mr-2" />
            加载中...
          </div>
        ) : records.length === 0 ? (
          <div className="py-8 text-center text-sm text-foreground/40">
            暂无传输记录
          </div>
        ) : (
          <div className="max-h-[420px] overflow-y-auto pr-1">
            {records.map((record) => (
              <TransferRow key={record.id} record={record} />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
