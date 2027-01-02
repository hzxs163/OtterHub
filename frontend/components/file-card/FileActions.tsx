import { useEffect, useRef, useState } from "react";
import {
  MoreVertical,
  Download,
  Trash2,
  Heart,
  Eye,
  Edit,
  Info,
  Link,
  Share2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface FileActionsProps {
  onDownload: () => void;
  onDelete: () => void;
  onView: () => void;
  onEdit: () => void;
  onToggleLike: () => void;
  onCopyLink: () => void;
  onShowDetail: () => void;
  onShare: () => void;
  isLiked: boolean;
}

export function FileActions({
  onDownload,
  onDelete,
  onView,
  onEdit,
  onToggleLike,
  onCopyLink,
  onShowDetail,
  onShare,
  isLiked,
}: FileActionsProps) {
  const IconColor = "text-foreground/80";
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    // 触屏上点击外部产生的 click 会被卡片行的 stopPropagation 拦掉，
    // 这里在捕获阶段监听 pointerdown，确保点外面一定能关掉菜单
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      // 菜单内容在 Portal 里，不在 rootRef 内，点菜单项不能被当成"外部"先关掉
      if (
        target instanceof Element &&
        target.closest('[data-slot="dropdown-menu-content"]')
      ) {
        return;
      }
      setMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  return (
    <div
      ref={rootRef}
      className="flex items-center gap-1"
      onClick={(e) => {
        if (menuOpen) e.stopPropagation();
      }}
    >
      {/* 收藏按钮 */}
      <Button
        variant="ghost"
        size="icon"
        title="收藏"
        className="h-10 w-10 text-foreground/80 hover:text-foreground bg-secondary/50 hover:bg-secondary/80 backdrop-blur-sm opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity rounded-xl"
        onClick={(e) => {
          e.stopPropagation();
          onToggleLike();
        }}
      >
        <Heart
          className={`h-4.5 w-4.5 transition-colors ${
            isLiked
              ? "text-pink-400 fill-pink-400"
              : "text-foreground/80 hover:text-pink-300"
          }`}
        />
      </Button>

      {/* 下拉菜单 */}
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            title="更多操作"
            className="h-10 w-10 text-foreground hover:text-foreground bg-secondary/50 hover:bg-secondary/80 backdrop-blur-sm opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity rounded-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <MoreVertical className="h-4.5 w-4.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="bg-popover border-glass-border min-w-[12rem] p-1.5"
          onPointerDownOutside={(e) => {
            e.preventDefault();
            setMenuOpen(false);
          }}
          onFocusOutside={(e) => {
            e.preventDefault();
            setMenuOpen(false);
          }}
        >
          {/* 查看 */}
          <DropdownMenuItem
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onView();
            }}
            className="text-foreground hover:bg-secondary/50 px-3 py-2.5 text-base gap-3"
          >
            <Eye className={`size-5 ${IconColor}`} />
            查看
          </DropdownMenuItem>

          {/* 分享 */}
          <DropdownMenuItem
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onShare();
            }}
            className="text-foreground hover:bg-secondary/50 px-3 py-2.5 text-base gap-3"
          >
            <Share2 className={`size-5 ${IconColor}`} />
            分享
          </DropdownMenuItem>

          {/* 复制链接 */}
          <DropdownMenuItem
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onCopyLink();
            }}
            className="text-foreground hover:bg-secondary/50 px-3 py-2.5 text-base gap-3"
          >
            <Link className={`size-5 ${IconColor}`} />
            复制链接
          </DropdownMenuItem>

          {/* 编辑 */}
          <DropdownMenuItem
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onEdit();
            }}
            className="text-foreground hover:bg-secondary/50 px-3 py-2.5 text-base gap-3"
          >
            <Edit className={`size-5 ${IconColor}`} />
            编辑
          </DropdownMenuItem>

          {/* 下载 */}
          <DropdownMenuItem
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onDownload();
            }}
            className="text-foreground hover:bg-secondary/50 px-3 py-2.5 text-base gap-3"
          >
            <Download className={`size-5 ${IconColor}`} />
            下载
          </DropdownMenuItem>

          {/* 详情 */}
          <DropdownMenuItem
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onShowDetail();
            }}
            className="text-foreground hover:bg-secondary/50 px-3 py-2.5 text-base gap-3"
          >
            <Info className={`size-5 ${IconColor}`} />
            详情
          </DropdownMenuItem>

          {/* 删除 */}
          <DropdownMenuItem
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onDelete();
            }}
            className="text-red-400 hover:bg-red-500/10 px-3 py-2.5 text-base gap-3"
          >
            <Trash2 className={`size-5 ${IconColor}`} />
            删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
