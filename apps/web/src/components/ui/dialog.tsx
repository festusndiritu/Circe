import * as D from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** A form in a dialog: scrolls inside itself, actions stay in view, Enter submits. */
export function FormDialog({
  open,
  onClose,
  title,
  description,
  submit,
  busy,
  disabled,
  destructive,
  onSubmit,
  children,
}: {
  open: boolean;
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
  return (
    <D.Root open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <D.Content
          {...(description ? {} : { "aria-describedby": undefined })}
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[92dvh] flex-col rounded-t-xl border bg-card shadow-xl outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl"
        >
          <div className="flex items-start justify-between gap-4 border-b p-5">
            <div className="grid gap-1.5">
              <D.Title className="font-semibold">{title}</D.Title>
              {description ? <D.Description className="text-sm text-muted-foreground">{description}</D.Description> : null}
            </div>
            <D.Close asChild>
              <Button variant="ghost" size="icon" className="-m-2" aria-label="Close" disabled={busy}>
                <X />
              </Button>
            </D.Close>
          </div>
          <form
            className="flex min-h-0 flex-col"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (!busy && !disabled) onSubmit();
            }}
          >
            <div className="grid min-h-0 gap-4 overflow-y-auto p-5">{children}</div>
            <div className="flex justify-end gap-2 border-t p-4">
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={busy || disabled}>
                {busy ? "Working..." : submit}
              </Button>
            </div>
          </form>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
