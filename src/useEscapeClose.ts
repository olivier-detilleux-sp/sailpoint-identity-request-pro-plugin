import { useEffect, useRef } from "react";

/**
 * Escape closes the panel or dialog opened last, one at a time: open panels
 * and dialogs are kept in a stack (mount order), the top one is closed.
 * A component that handles Escape itself (for example an input) calls
 * `preventDefault()`, and the stack then leaves the key alone.
 */
interface StackEntry {
  close: () => void;
}

const stack: StackEntry[] = [];
let listening = false;

const onKeyDown = (e: KeyboardEvent) => {
  if (e.key !== "Escape" || e.defaultPrevented || stack.length === 0) return;
  e.preventDefault();
  stack[stack.length - 1].close();
};

/**
 * Registers `onClose` in the Escape stack while `open` is true. The latest
 * `onClose` is always the one called (no need to memoize it).
 */
export const useEscapeClose = (open: boolean, onClose: () => void) => {
  const latest = useRef(onClose);
  latest.current = onClose;

  useEffect(() => {
    if (!open) return;
    const entry: StackEntry = { close: () => latest.current() };
    stack.push(entry);
    if (!listening) {
      window.addEventListener("keydown", onKeyDown);
      listening = true;
    }
    return () => {
      const index = stack.indexOf(entry);
      if (index >= 0) stack.splice(index, 1);
    };
  }, [open]);
};
