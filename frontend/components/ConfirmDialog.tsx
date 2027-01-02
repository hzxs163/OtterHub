"use client";

import { useConfirmStore } from "@/stores/confirm-store";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export function ConfirmDialog() {
  const { open, options, settle } = useConfirmStore();
  const isDanger = options.tone === "danger";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && settle(false)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{options.title}</DialogTitle>
          {options.description && (
            <DialogDescription className="whitespace-pre-line">
              {options.description}
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => settle(false)}>
            {options.cancelText ?? "取消"}
          </Button>
          <Button
            variant={isDanger ? "destructive" : "default"}
            onClick={() => settle(true)}
            autoFocus
          >
            {options.confirmText ?? "确定"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
