import { CircleHelp, ExternalLink, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api, type Domain } from "@/api";
import { Confirm, Field, IconButton } from "@/components/common";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/input";
import { err } from "@/pages/shared";

export function DomainCard({ d, onChange, showService }: { d: Domain; onChange: () => void; showService?: boolean }) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    await fn().catch(err);
    setBusy(false);
    onChange();
  };
  const check = () =>
    run(async () => {
      const r = await api<{ ok: boolean; detail: string }>(`/api/domains/${d.id}/check`, {});
      (r.ok ? toast.success : toast.error)(`${d.host}: ${r.detail}`);
    });
  const tone = d.status === "synced" ? "border-success/40 bg-success/10 text-success" : d.status === "error" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-warning/40 bg-warning/10 text-warning";
  return (
    <Card className="gap-3 p-4">
      <div className="flex items-center gap-1">
        <IconButton label="Published through your Cloudflare tunnel, so Cloudflare answers HTTPS for you" className="size-8" disabled>
          <CircleHelp />
        </IconButton>
        <IconButton label="Publish to Cloudflare again" className="size-8" disabled={busy} onClick={() => run(async () => void (await api(`/api/domains/${d.id}/sync`, {})))}>
          <RefreshCw className={busy ? "animate-spin" : ""} />
        </IconButton>
        <IconButton label="Check that the public address answers" className="size-8" disabled={busy} onClick={check}>
          <ShieldCheck />
        </IconButton>
        <Confirm title={`Remove ${d.host}?`} description="The tunnel route is removed, and the DNS record too if Reploy created it and no other path uses it." action="Remove" destructive onConfirm={() => run(async () => void (await api(`/api/domains/${d.id}`, undefined, "DELETE")))}>
          <IconButton label="Remove domain" className="size-8" disabled={busy}>
            <Trash2 />
          </IconButton>
        </Confirm>
      </div>
      <a href={`https://${d.host}${d.path}`} target="_blank" rel="noreferrer" className="flex items-center gap-2 font-medium hover:underline">
        <span className="truncate">{d.host}</span>
        <ExternalLink className="size-4 shrink-0" />
      </a>
      <div className="flex flex-wrap items-center gap-1.5">
        {showService ? <Badge>{`${d.projectName} / ${d.serviceName}`}</Badge> : null}
        <Badge>Path: {d.path}</Badge>
        <Badge>Port: {d.port}</Badge>
        <Badge>HTTPS</Badge>
        <Badge>Cert: cloudflare</Badge>
        <button type="button" disabled={busy} onClick={check} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${tone}`}>
          <RefreshCw className={`size-3 ${busy ? "animate-spin" : ""}`} /> Validate DNS
        </button>
      </div>
      {d.target ? <p className="text-xs text-muted-foreground">Sends traffic to {d.target}</p> : null}
      {d.error ? <p className="text-xs text-destructive">{d.error}</p> : null}
      {d.status === "pending" ? <p className="text-xs text-muted-foreground">Saved, not yet published. Connect Cloudflare on the This PC page, then publish.</p> : null}
    </Card>
  );
}

export function AddDomain({ open, onClose, services, onSaved, defaultPort }: { open: boolean; onClose: () => void; services: { id: string; label: string }[]; onSaved: () => void; defaultPort?: number }) {
  const blank = { serviceId: "", host: "", path: "/", port: defaultPort ? String(defaultPort) : "", target: "" };
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const serviceId = f.serviceId || (services.length === 1 ? services[0]!.id : "");
  const field = (k: keyof typeof blank) => ({ id: `dom-${k}`, value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const close = () => (setF(blank), onClose());

  async function save() {
    setBusy(true);
    try {
      const d = await api<Domain>(`/api/services/${serviceId}/domains`, { ...f, port: Number(f.port) });
      if (d.status === "error") toast.error(d.error ?? "Could not publish");
      else toast.success(d.status === "synced" ? "Domain published" : "Domain saved");
      onSaved();
      close();
    } catch (e) {
      err(e);
    }
    setBusy(false);
  }

  return (
    <FormDialog open={open} onClose={close} title="Add domain" description="Reploy adds a tunnel route and a DNS record. Anything already pointing elsewhere is left alone." submit="Add domain" busy={busy} disabled={!serviceId || !f.host || !f.port} onSubmit={save}>
      {services.length > 1 ? (
        <Field label="Service" id="dom-service">
          <Select id="dom-service" value={serviceId} onChange={(v) => setF({ ...f, serviceId: v })} options={services.map((s) => ({ value: s.id, label: s.label }))} placeholder="Choose a service" />
        </Field>
      ) : null}
      <Field label="Hostname" id="dom-host">
        <Input {...field("host")} placeholder="shop.example.com" autoComplete="off" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Path" id="dom-path">
          <Input {...field("path")} />
        </Field>
        <Field label="Container port" id="dom-port">
          <Input {...field("port")} inputMode="numeric" placeholder="3000" />
        </Field>
      </div>
      <Field label="Send traffic to (optional)" id="dom-target" hint="Leave empty to reach the service directly. Set it if a proxy sits in front, for example http://caddy:80.">
        <Input {...field("target")} placeholder="http://service:port" />
      </Field>
    </FormDialog>
  );
}
