import * as S from "@radix-ui/react-switch";
import * as React from "react";
import { cn } from "@/lib/utils";

export const Switch = ({ className, ...p }: React.ComponentProps<typeof S.Root>) => (
  <S.Root
    className={cn("inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent bg-muted-foreground/30 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=checked]:bg-primary disabled:opacity-50", className)}
    {...p}
  >
    <S.Thumb className="block size-4 translate-x-px rounded-full bg-background shadow transition-transform data-[state=checked]:translate-x-[17px]" />
  </S.Root>
);
