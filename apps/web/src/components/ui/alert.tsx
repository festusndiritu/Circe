import { cva, type VariantProps } from "class-variance-authority";
import { AlertCircle, Info, TriangleAlert } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

const variants = cva("flex items-start gap-3 rounded-lg border px-4 py-3 text-sm [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0", {
  variants: {
    variant: {
      default: "bg-card",
      warning: "border-warning/40 bg-warning/10 text-warning",
      destructive: "border-destructive/40 bg-destructive/10 text-destructive",
    },
  },
  defaultVariants: { variant: "default" },
});
const ICON = { default: Info, warning: TriangleAlert, destructive: AlertCircle };

export function Alert({ className, variant = "default", children, ...p }: React.ComponentProps<"div"> & VariantProps<typeof variants>) {
  const Icon = ICON[variant ?? "default"];
  return (
    <div role={variant === "destructive" ? "alert" : undefined} className={cn(variants({ variant }), className)} {...p}>
      <Icon />
      <div>{children}</div>
    </div>
  );
}
