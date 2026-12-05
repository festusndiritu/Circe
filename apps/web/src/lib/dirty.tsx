import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * Unsaved-change guards.
 *
 * Every form registers a "am I dirty?" function here. While any is dirty:
 *   - closing or reloading the window asks the browser to confirm,
 *   - clicking a link to another page, or going back, is held and an in-page bar asks what to do.
 * Nothing here opens a dialog.
 */

type Entry = { dirty: () => boolean; reset: () => void };
const entries = new Set<Entry>();

export const anyDirty = () => [...entries].some((e) => e.dirty());

let pending: { go: () => void } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

/** The navigation being held back, or null. Used by the bar in the shell. */
export function usePendingLeave() {
  return useSyncExternalStore(subscribe, () => pending);
}

/** Run `go` now, or hold it until the person decides what to do with their unsaved changes. */
export function guardedNavigate(go: () => void) {
  if (!anyDirty()) return go();
  pending = { go };
  emit();
}

export function keepEditing() {
  pending = null;
  emit();
}

export function discardAndLeave() {
  const p = pending;
  pending = null;
  for (const e of [...entries]) e.reset();
  emit();
  p?.go();
}

/** Register a form that already knows whether it is dirty. */
export function useDirtyFlag(dirty: boolean) {
  const ref = useRef(dirty);
  ref.current = dirty;
  useEffect(() => {
    const e: Entry = { dirty: () => ref.current, reset: () => void 0 };
    entries.add(e);
    return () => void entries.delete(e);
  }, []);
}

const FIELDS = 'input, textarea, select, [role="switch"], [role="checkbox"], [role="radio"], button[aria-haspopup="menu"][id]';

/** What the person has entered, as one string. Controls marked data-dirty-ignore (search boxes, filters) are skipped. */
export function serialize(root: HTMLElement): string {
  const out: string[] = [];
  root.querySelectorAll<HTMLElement>(FIELDS).forEach((el, i) => {
    if (el.closest("[data-dirty-ignore]")) return;
    const type = (el as HTMLInputElement).type;
    if (type === "button" || type === "submit" || type === "search" || type === "hidden") return;
    const v = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ? el.value : "";
    const c = el instanceof HTMLInputElement ? el.checked : "";
    out.push(`${i}|${el.tagName}|${v}|${c}|${el.getAttribute("aria-checked") ?? ""}|${el.getAttribute("role") === "combobox" || el.hasAttribute("aria-haspopup") ? el.textContent : ""}`);
  });
  return out.join("\n");
}

/**
 * Dirty tracking for a region of fields, with no per-field wiring. Attach `ref` to the form (or any wrapper).
 * The values present before the person touches anything are the baseline, so fields that fill in late
 * (loaded defaults) do not count. Call `reset()` after a successful save to take a new baseline.
 */
export function useDirtyScope<T extends HTMLElement = HTMLFormElement>(enabled = true) {
  const ref = useRef<T>(null);
  const base = useRef<string | null>(null);
  const touched = useRef(false);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);

  const compute = useCallback(() => {
    const el = ref.current;
    const d = !!el && enabled && touched.current && base.current !== null && serialize(el) !== base.current;
    dirtyRef.current = d;
    setDirty(d);
    return d;
  }, [enabled]);

  const reset = useCallback(() => {
    touched.current = false;
    base.current = ref.current ? serialize(ref.current) : null;
    dirtyRef.current = false;
    setDirty(false);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const settle = () => {
      if (!touched.current) base.current = serialize(el);
    };
    settle();
    const obs = new MutationObserver(() => requestAnimationFrame(settle));
    obs.observe(el, { childList: true, subtree: true });
    const onEdit = (e: Event) => {
      if ((e.target as HTMLElement | null)?.closest?.("[data-dirty-ignore]")) return;
      touched.current = true;
      // Radix controls update after the event, so measure on the next frame.
      requestAnimationFrame(compute);
    };
    const events = ["input", "change", "click", "keyup"] as const;
    events.forEach((n) => el.addEventListener(n, onEdit, true));
    const entry: Entry = { dirty: () => dirtyRef.current, reset };
    entries.add(entry);
    return () => {
      obs.disconnect();
      events.forEach((n) => el.removeEventListener(n, onEdit, true));
      entries.delete(entry);
    };
  }, [compute, reset]);

  return { ref, dirty, reset };
}

/** Install once, at the root of the app. */
export function installLeaveGuards() {
  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (!anyDirty()) return;
    e.preventDefault();
    e.returnValue = "";
  };
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || !anyDirty()) return;
    const a = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    const href = a?.getAttribute("href");
    if (!a || !href?.startsWith("#") || a.target === "_blank") return;
    e.preventDefault();
    guardedNavigate(() => void (location.hash = href));
  };
  addEventListener("beforeunload", onBeforeUnload);
  document.addEventListener("click", onClick, true);
  return () => {
    removeEventListener("beforeunload", onBeforeUnload);
    document.removeEventListener("click", onClick, true);
  };
}

/** For the hash router: called when the hash changed. Returns true when the change must be ignored (and was held). */
export function holdHashChange(to: string, from: string): boolean {
  if (!anyDirty() || to === from) return false;
  history.replaceState(null, "", from || "#/");
  guardedNavigate(() => void (location.hash = to));
  return true;
}
