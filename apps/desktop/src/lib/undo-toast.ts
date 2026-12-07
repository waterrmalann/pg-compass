import { toast } from "sonner";

/**
 * How long a toast with an Undo button stays up. Longer than Sonner's 4s
 * default so there is time to reach the button. Sonner pauses the timer while
 * the pointer is over the toasts.
 */
export const UNDO_TOAST_DURATION_MS = 8000;

export interface UndoOutcome {
  ok: boolean;
  error?: string;
}

interface SuccessWithUndoOptions {
  /** Runs the reverse of the action that was just taken. */
  undo: () => Promise<UndoOutcome>;
  /** Shown once the undo succeeds. */
  undoneMessage: string;
}

/**
 * Shows a success toast with an Undo button. The button works once; the
 * result of undoing is reported in a follow-up toast.
 */
export function toastSuccessWithUndo(
  message: string,
  options: SuccessWithUndoOptions,
): void {
  let undoStarted = false;

  async function runUndo(): Promise<void> {
    try {
      const outcome = await options.undo();
      if (!outcome.ok) {
        toast.error("Undo failed", { description: outcome.error });
        return;
      }
      toast.success(options.undoneMessage);
    } catch (err) {
      toast.error("Undo failed", { description: (err as Error).message });
    }
  }

  toast.success(message, {
    duration: UNDO_TOAST_DURATION_MS,
    action: {
      label: "Undo",
      onClick: () => {
        if (undoStarted) return;
        undoStarted = true;
        void runUndo();
      },
    },
  });
}
