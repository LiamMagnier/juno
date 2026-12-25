"use client";

import * as React from "react";
import { toast } from "sonner";

import { PRODUCTS } from "@/components/app/product-switch";

/**
 * The shell's keyboard shortcuts — the ones that are not owned by a single
 * surface. Listed (and kept in step) in `ShortcutsSheet` (command-palette.tsx).
 *
 *   ⌘⇧S   toggle the sidebar (normal ⇄ compact)
 *   ⌘⇧F   toggle Focus / Canvas Mode
 *   ⇧Esc  focus the composer
 *   ⌘⇧C   copy the last response      → `juno:copy-last-response` (chat-view)
 *   ⌘⇧;   copy the last code block    (read from the transcript DOM)
 *   ⌘⇧L   toggle the theme            → `juno:toggle-theme` (command palette)
 *   ⌘⇧1   Chat                        → `juno:go-product` (app-shell pushes)
 *   ⌘⇧2   Code                        → `juno:go-product`
 *
 * ⌘K / ⌘⇧O / ⌘/ live in the command palette, which has always owned them.
 * Everything here is a modifier chord, so it is safe to fire while typing —
 * none of it types a character — except ⇧Esc, which is what a person presses
 * to get BACK to the composer from wherever focus wandered.
 */
export function useGlobalShortcuts({
  onToggleSidebar,
  onToggleFocus,
}: {
  onToggleSidebar: () => void;
  onToggleFocus?: () => void;
}) {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Escape" && e.shiftKey && !mod) {
        const field = document.getElementById("juno-composer-textarea") as HTMLTextAreaElement | null;
        if (field && !field.disabled) {
          e.preventDefault();
          field.focus();
          field.setSelectionRange(field.value.length, field.value.length);
        }
        return;
      }
      if (!mod || !e.shiftKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        onToggleSidebar();
      } else if (key === "f") {
        e.preventDefault();
        if (onToggleFocus) onToggleFocus();
        else window.dispatchEvent(new CustomEvent("juno:toggle-focus"));
      } else if (key === "c") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("juno:copy-last-response"));
      } else if (e.code === "Semicolon" || key === ";" || key === ":") {
        e.preventDefault();
        // Assistant fences render as AicssCodeBlock (aicss/code-block.tsx),
        // which deliberately has no <pre> — one element per row so the line
        // numbers are un-selectable — and stamps the raw source on `data-code`
        // instead. The old `pre code` query matched nothing and this chord
        // toasted "no code block" on every conversation that had one.
        const blocks = document.querySelectorAll<HTMLElement>('[role="log"] .aicss-cb[data-code]');
        const last = blocks[blocks.length - 1];
        const text = last?.dataset.code?.trim();
        if (!text) {
          toast.message("No code block in this conversation yet.");
          return;
        }
        navigator.clipboard
          .writeText(text)
          .then(() => toast.success("Copied the last code block."))
          .catch(() => toast.error("Could not copy."));
      } else if (key === "l") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("juno:toggle-theme"));
      } else if (e.code === "Digit1" || e.code === "Digit2") {
        e.preventDefault();
        // `e.code`, not `e.key`: with Shift held, `e.key` is "!" / "@" on a US
        // layout and something else again on every other one. The chord is the
        // physical key.
        //
        // ⌘⇧n rather than the Mac app's ⌘n: ⌘1–⌘8 are browser tab switching on
        // macOS and cannot be reliably preempted, and ⌘⇧ is the chord family
        // this hook already owns. PRODUCTS is the one list the sidebar's switch
        // reads too, so the order can never drift between key and pill — which
        // is why losing Work moved Code from ⌘⇧3 to ⌘⇧2 here without a second
        // edit: the digits index that list. ⌘⇧3 is deliberately NOT caught any
        // more, so it falls through to the browser rather than being swallowed
        // by a chord that no longer goes anywhere.
        const product = PRODUCTS[Number(e.code.slice(-1)) - 1];
        if (product) window.dispatchEvent(new CustomEvent("juno:go-product", { detail: product.href }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onToggleSidebar, onToggleFocus]);
}
