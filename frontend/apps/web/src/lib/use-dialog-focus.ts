import { type RefObject, useEffect } from "react";

export function useDialogFocus(dialogRef: RefObject<HTMLDialogElement | null>) {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const active = document.activeElement;
      if (!dialog.open || !(active instanceof HTMLElement) || !dialog.contains(active)) return;
      const bounds = dialog.getBoundingClientRect();
      const rect = active.getBoundingClientRect();
      // Keep the focus outline visible without scrolling the page behind the modal.
      const margin = 6;
      if (rect.top < bounds.top + margin) dialog.scrollTop += rect.top - bounds.top - margin;
      else if (rect.bottom > bounds.bottom - margin)
        dialog.scrollTop += rect.bottom - bounds.bottom + margin;
    });
    observer.observe(dialog);
    return () => observer.disconnect();
  }, [dialogRef]);
}
