import { useLayoutEffect, useRef } from "react";

/**
 * Focus a newly added field without drilling focus props through the editor.
 * Native Tab follows document order, and inline display buttons enter edit
 * mode when focused.
 */
const ENTER_EDIT_EVENT = "presupuestador:enter-edit";

/** Ask the field with this nav id to enter edit mode (no-op if absent). */
export function requestEditFocus(navId: string): void {
  if (typeof window === "undefined" || !navId) return;
  window.dispatchEvent(new CustomEvent<string>(ENTER_EDIT_EVENT, { detail: navId }));
}

export function useEnterEditSignal(
  navId: string | undefined,
  editing: boolean,
  onEnter: () => void,
): void {
  const onEnterRef = useRef<() => void>(() => {});
  // Layout effects: the child subscribes (and syncs the handler) before
  // the parent's layout effect can dispatch on the same commit — a passive
  // effect here would miss same-commit signals (new-row auto-edit).
  useLayoutEffect(() => {
    onEnterRef.current = onEnter;
  });
  useLayoutEffect(() => {
    if (!navId || editing) return;
    const handler = (e: Event) => {
      if ((e as CustomEvent<string>).detail === navId) onEnterRef.current();
    };
    window.addEventListener(ENTER_EDIT_EVENT, handler);
    return () => window.removeEventListener(ENTER_EDIT_EVENT, handler);
  }, [navId, editing]);
}
