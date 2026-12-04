import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown } from "lucide-react";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const DropdownMenu = Menu.Root;
export const DropdownTrigger = Menu.Trigger;
export const DropdownSeparator = () => <Menu.Separator className="-mx-1 my-1 h-px bg-border" />;
export const DropdownLabel = (p: React.ComponentProps<typeof Menu.Label>) => <Menu.Label className="px-2 py-1.5 text-xs font-medium text-muted-foreground" {...p} />;

export const DropdownContent = ({ className, ...p }: React.ComponentProps<typeof Menu.Content>) => (
  <Menu.Portal>
    <Menu.Content
      sideOffset={6}
      collisionPadding={8}
      className={cn("z-[60] max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] min-w-44 overflow-y-auto rounded-lg border bg-card p-1 text-sm shadow-lg", className)}
      {...p}
    />
  </Menu.Portal>
);

const item =
  "relative flex cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 outline-none data-[highlighted]:bg-muted data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0";

export const DropdownItem = ({ className, destructive, ...p }: React.ComponentProps<typeof Menu.Item> & { destructive?: boolean }) => (
  <Menu.Item className={cn(item, destructive && "text-destructive", className)} {...p} />
);

export interface Option {
  value: string;
  label: React.ReactNode;
}

const Tick = () => (
  <Menu.ItemIndicator className="absolute right-2">
    <Check />
  </Menu.ItemIndicator>
);

/** Single choice. Used for form fields and for sort or filter controls. */
export function Select({
  value,
  onChange,
  options,
  placeholder = "Select...",
  prefix,
  className,
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  options: Option[];
  placeholder?: string;
  prefix?: string;
  className?: string;
  id?: string;
}) {
  const current = options.find((o) => o.value === value);
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button id={id} type="button" variant="outline" className={cn("justify-between gap-3 font-normal", className)}>
          <span className="truncate">
            {prefix ? <span className="text-muted-foreground">{prefix} </span> : null}
            {current?.label ?? <span className="text-muted-foreground">{placeholder}</span>}
          </span>
          <ChevronDown className="opacity-60" />
        </Button>
      </Menu.Trigger>
      <DropdownContent align="start" className="min-w-[var(--radix-dropdown-menu-trigger-width)]">
        <Menu.RadioGroup value={value} onValueChange={onChange}>
          {options.map((o) => (
            <Menu.RadioItem key={o.value} value={o.value} className={cn(item, "pr-8")}>
              {o.label}
              <Tick />
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
        {options.length === 0 ? <p className="px-2 py-1.5 text-muted-foreground">Nothing to choose</p> : null}
      </DropdownContent>
    </Menu.Root>
  );
}

/** Multiple choice filter. An empty selection means "everything". */
export function FilterMenu({ label, options, selected, onChange }: { label: string; options: Option[]; selected: string[]; onChange: (v: string[]) => void }) {
  const text = selected.length === 0 ? `All ${label}` : selected.length === 1 ? <span className="capitalize">{options.find((o) => o.value === selected[0])?.label}</span> : `${selected.length} ${label}`;
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button type="button" variant="outline" className={cn("justify-between gap-3 font-normal", selected.length && "border-foreground/30")}>
          <span className="truncate">{text}</span>
          <ChevronDown className="opacity-60" />
        </Button>
      </Menu.Trigger>
      <DropdownContent align="end">
        {options.map((o) => (
          <Menu.CheckboxItem
            key={o.value}
            className={cn(item, "pr-8 capitalize")}
            checked={selected.includes(o.value)}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(on) => onChange(on ? [...selected, o.value] : selected.filter((v) => v !== o.value))}
          >
            {o.label}
            <Tick />
          </Menu.CheckboxItem>
        ))}
        {selected.length ? (
          <>
            <DropdownSeparator />
            <DropdownItem onSelect={() => onChange([])}>Clear filter</DropdownItem>
          </>
        ) : null}
      </DropdownContent>
    </Menu.Root>
  );
}
