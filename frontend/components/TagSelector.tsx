"use client";

import { Plus, Tag } from "lucide-react";
import { FileTag } from "@shared/types";
import { cn } from "@/lib/utils";
import { TAG_CONFIG } from "@/lib/utils";
import { FileTagBadge } from "@/components/FileTagBadge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useState } from "react";

interface TagSelectorProps {
  tags: FileTag[];
  customTags?: string[];
  onTagsChange: (tags: FileTag[]) => void;
  onCustomTagsChange?: (tags: string[]) => void;
  disabled?: boolean;
  placeholder?: string;
  availableCustomTags?: string[];
}

export function TagSelector({
  tags,
  customTags = [],
  onTagsChange,
  onCustomTagsChange,
  disabled = false,
  placeholder = "添加标签...",
  availableCustomTags = [],
}: TagSelectorProps) {
  const [inputValue, setInputValue] = useState("");

  // 获取可添加的标签（已添加的不再显示）
  const availableTags = Object.values(FileTag).filter(
    (tag) => !tags.includes(tag)
  );

  // 获取可添加的自定义标签（已添加的不再显示）
  const availableCustom = availableCustomTags.filter(
    (tag) => !customTags.includes(tag)
  );

  // 添加标签
  const handleAddTag = (tag: FileTag) => {
    if (!tags.includes(tag)) {
      onTagsChange([...tags, tag]);
    }
  };

  // 移除标签
  const handleRemoveTag = (tagToRemove: FileTag) => {
    onTagsChange(tags.filter((tag) => tag !== tagToRemove));
  };

  // 添加自定义标签
  const handleAddCustomTag = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (customTags.includes(trimmed)) return;
    onCustomTagsChange?.([...customTags, trimmed]);
    setInputValue("");
  };

  // 移除自定义标签
  const handleRemoveCustomTag = (tagToRemove: string) => {
    onCustomTagsChange?.(customTags.filter((tag) => tag !== tagToRemove));
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 min-h-9.5 p-2 rounded-lg bg-secondary/30 border border-glass-border">
        {/* 已选标签：纯展示 + 删除 */}
        {tags.map((tag) => (
          <FileTagBadge
            key={tag}
            tag={tag}
            onRemove={() => handleRemoveTag(tag)}
          />
        ))}

        {/* 自定义标签：纯展示 + 删除 */}
        {customTags.map((tag) => (
          <FileTagBadge
            key={tag}
            tag={tag}
            onRemove={() => handleRemoveCustomTag(tag)}
          />
        ))}

        {/* 自定义标签输入 */}
        {!disabled && (
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && inputValue.trim()) {
                  handleAddCustomTag(inputValue);
                  e.preventDefault();
                }
              }}
              placeholder="输入自定义标签..."
              className="flex-1 min-w-20 px-2 py-1 text-sm bg-transparent border-0 outline-none text-foreground placeholder:text-foreground/50"
              disabled={disabled}
            />
          </div>
        )}

        {/* 独立的 Dropdown Trigger */}
        {!disabled &&
          (availableTags.length > 0 || availableCustom.length > 0) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-sm text-foreground/70 hover:bg-secondary/50 transition-colors"
                >
                  <Plus className="h-4 w-4" />
                  {tags.length === 0 && customTags.length === 0 && placeholder}
                </button>
              </DropdownMenuTrigger>

              <DropdownMenuContent
                align="start"
                className="bg-popover border-glass-border min-w-50"
              >
                {/* 内置标签 */}
                {availableTags.map((tag) => {
                  const config = TAG_CONFIG[tag];
                  return (
                    <DropdownMenuItem
                      key={tag}
                      onClick={() => handleAddTag(tag)}
                      className="text-foreground hover:bg-secondary/50 focus:bg-secondary/50 cursor-pointer"
                    >
                      <div className="flex items-center justify-between w-full">
                        <div className="flex items-center gap-2">
                          <Tag
                            className={cn(
                              "h-4 w-4",
                              config?.textColor || "text-foreground/60"
                            )}
                          />
                          <span
                            className={cn(
                              "text-foreground",
                              config?.textColor || "text-foreground/60"
                            )}
                          >
                            {config?.label || tag}
                          </span>
                        </div>
                        <span
                          className={cn(
                            "text-xs px-2 py-0.5 rounded",
                            config?.bgColor || "bg-secondary/30",
                            config?.textColor || "text-foreground/60"
                          )}
                        >
                          {config?.description || ""}
                        </span>
                      </div>
                    </DropdownMenuItem>
                  );
                })}

                {/* 自定义标签（之前用过的） */}
                {availableCustom.map((tag) => (
                  <DropdownMenuItem
                    key={tag}
                    onClick={() => handleAddCustomTag(tag)}
                    className="text-foreground hover:bg-secondary/50 focus:bg-secondary/50 cursor-pointer"
                  >
                    <div className="flex items-center justify-between w-full">
                      <div className="flex items-center gap-2">
                        <Tag className="h-4 w-4 text-primary" />
                        <span className="text-foreground">{tag}</span>
                      </div>
                      <span className="text-xs px-2 py-0.5 rounded bg-primary/10 text-primary">
                        自定义
                      </span>
                    </div>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
      </div>
    </div>
  );
}
