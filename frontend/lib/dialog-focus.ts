import { useEffect, useEffectEvent } from "react";

// The ticket and confirmation can unmount in either order on a fill or resize.
type Dialog = { root: HTMLElement; opener: HTMLElement | null };
const dialogs: Dialog[] = [];
let originalOverflow = "";

export function useDialogFocus(
  open: boolean,
  selector: string,
  onClose: () => void,
) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const root = document.querySelector<HTMLElement>(selector);
    if (!root) return;
    if (!dialogs.length) {
      originalOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    const dialog = { root, opener: previous };
    dialogs.push(dialog);
    const controls = () =>
      Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex="0"]',
        ),
      ).filter((el) => el.getClientRects().length > 0);
    controls()[0]?.focus();
    const keydown = (e: KeyboardEvent) => {
      if (dialogs.at(-1) !== dialog) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
      if (e.key !== "Tab") return;
      const nodes = controls();
      const first = nodes[0],
        last = nodes.at(-1);
      if (!first) {
        e.preventDefault();
        return;
      }
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      const index = dialogs.indexOf(dialog);
      const child = dialogs[index + 1];
      dialogs.splice(index, 1);
      if (!dialogs.length) document.body.style.overflow = originalOverflow;
      if (child) {
        // A desktop ticket remains visible after the mobile sheet is retired.
        if (!child.opener?.getClientRects().length) child.opener = dialog.opener;
      } else if (dialog.opener?.getClientRects().length) {
        dialog.opener.focus({ preventScroll: true });
      } else if (!dialogs.length) {
        document.querySelector<HTMLElement>(".mobile-ticket-trigger")?.focus({ preventScroll: true });
      }
    };
  }, [open, selector]);
}
