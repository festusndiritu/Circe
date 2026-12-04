import { toast } from "sonner";

export const go = (hash: string) => (location.hash = hash);
export const err = (e: unknown) => toast.error((e as Error).message);
export const matches = (q: string, ...fields: string[]) => fields.join(" ").toLowerCase().includes(q.trim().toLowerCase());
export const passes = (selected: string[], value: string) => selected.length === 0 || selected.includes(value);
export const options = (values: string[]) => [...new Set(values)].sort().map((v) => ({ value: v, label: v.replace(/_/g, " ") }));
