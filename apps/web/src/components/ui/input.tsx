import * as React from "react";
import { cn } from "@/lib/utils";

export const Input = ({ className, ...props }: React.ComponentProps<"input">) => (
  <input
    className={cn(
      "flex h-9 w-full min-w-0 rounded-md border bg-muted/50 px-3 py-1 text-sm shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
      className,
    )}
    {...props}
  />
);
