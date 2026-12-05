import { ArrowLeft } from "lucide-react";
import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { useDirtyScope } from "@/lib/dirty";

/**
 * Panels replace dialogs. A panel opens in the main screen area in place of the page behind it (which stays
 * mounted, so its scroll position and filters are still there when the panel closes). Nothing floats, and
 * nothing dims the rest of the screen.
 */
export interface PanelHost {
  slot: HTMLElement | null;
  /** Called while a panel is mounted. Returns the cleanup. */
  open(): () => void;
}
export const PanelContext = createContext<PanelHost>({ slot: null, open: () => () => {} });

export function Panel({
  title,
  description,
  back = "Back",
  onBack,
  actions,
  footer,
  width = "max-w-3xl",
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  back?: string;
  onBack: () => void;
  actions?: ReactNode;
  footer?: ReactNode;
  width?: string;
  children: ReactNode;
}) {
  const host = useContext(PanelContext);
  useEffect(() => host.open(), [host]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if ((e.target as HTMLElement | null)?.closest?.('[role="menu"], [role="listbox"]')) return;
      onBack();
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [onBack]);
  if (!host.slot) return null;
  return createPortal(
    <section aria-label={typeof title === "string" ? title : undefined} className={`mx-auto grid w-full ${width} gap-5`}>
      <div className="grid gap-3">
        <Button type="button" variant="ghost" size="sm" className="-ml-2 justify-self-start text-muted-foreground" onClick={onBack}>
          <ArrowLeft /> {back}
        </Button>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid min-w-0 gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
            {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      </div>
      {children}
      {footer}
    </section>,
    host.slot,
  );
}

/** A form that takes the screen: Enter submits, actions stay in view, and leaving with unsaved edits asks first (in the page). */
export function FormPanel({
  open = true,
  onClose,
  title,
  description,
  submit,
  busy,
  disabled,
  destructive,
  guard = true,
  onSubmit,
  children,
}: {
  open?: boolean;
  /** Ask before discarding edits. Turn off for panels that hold no data worth keeping (a terminal). */
  guard?: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  submit: string;
  busy?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  onSubmit: () => void;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <FormPanelBody onClose={onClose} title={title} description={description} submit={submit} busy={busy} disabled={disabled} destructive={destructive} guard={guard} onSubmit={onSubmit}>
      {children}
    </FormPanelBody>
  );
}

function FormPanelBody({ onClose, title, description, submit, busy, disabled, destructive, guard = true, onSubmit, children }: Omit<Parameters<typeof FormPanel>[0], "open">) {
  const { ref, dirty } = useDirtyScope<HTMLFormElement>(guard);
  const [leaving, setLeaving] = useState(false);
  const leave = () => (busy ? undefined : dirty ? setLeaving(true) : onClose());
  useEffect(() => {
    if (!dirty) setLeaving(false);
  }, [dirty]);
  return (
    <Panel title={title} description={description} onBack={leave} width="max-w-2xl">
      <form
        ref={ref}
        className="grid gap-5 rounded-xl border bg-card p-5"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (!busy && !disabled) onSubmit();
        }}
      >
        <div className="grid gap-4">{children}</div>
        {leaving ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
            <span>You have changes that are not saved.</span>
            <span className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setLeaving(false)}>
                Keep editing
              </Button>
              <Button type="button" size="sm" variant="destructive" onClick={onClose}>
                Discard changes
              </Button>
            </span>
          </div>
        ) : null}
        <div className="flex justify-end gap-2 border-t pt-4">
          <Button type="button" variant="outline" onClick={leave} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={busy || disabled}>
            {busy ? "Working..." : submit}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
