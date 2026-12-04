import * as React from "react";
import { cn } from "@/lib/utils";

type P = React.ComponentProps<"div">;
export const Card = ({ className, ...p }: P) => <div className={cn("flex flex-col gap-4 rounded-xl border bg-card py-5 shadow-xs", className)} {...p} />;
export const CardHeader = ({ className, ...p }: P) => <div className={cn("flex flex-col gap-1 px-5", className)} {...p} />;
export const CardTitle = ({ className, ...p }: P) => <div className={cn("font-semibold leading-none", className)} {...p} />;
export const CardDescription = ({ className, ...p }: P) => <div className={cn("text-sm text-muted-foreground", className)} {...p} />;
export const CardContent = ({ className, ...p }: P) => <div className={cn("px-5", className)} {...p} />;
