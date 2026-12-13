"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export type ConfirmUnsavedChangesDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  title?: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
};

export function ConfirmUnsavedChangesDialog({
  open,
  onOpenChange,
  onConfirm,
  title = "Discard changes?",
  description = "You have unsaved changes. If you close now, your edits will be lost.",
  confirmLabel = "Discard changes",
  cancelLabel = "Keep editing",
}: ConfirmUnsavedChangesDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="rounded-2xl border-stone-200/90 bg-white p-6 shadow-2xl sm:max-w-[440px]">
        <AlertDialogHeader>
          <AlertDialogTitle className="font-display text-base font-bold text-stone-900">
            {title}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-xs leading-relaxed text-stone-500">
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="mt-2 gap-2">
          <AlertDialogCancel
            onClick={() => onOpenChange(false)}
            className="h-9.5 rounded-xl border-stone-200 bg-white px-4 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            {cancelLabel}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              onOpenChange(false);
              onConfirm();
            }}
            className="h-9.5 rounded-xl bg-red-600 px-4 text-xs font-bold text-white hover:bg-red-700"
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
