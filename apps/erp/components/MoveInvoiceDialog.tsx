"use client";

import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ErrorBanner } from "@/components/ErrorBanner";
import { SearchableCustomerSelect } from "@/components/SearchableCustomerSelect";
import { apiFetch } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/useAsyncAction";
import type { MoveOptions, MoveSaleRow } from "@/lib/invoice-move";

const money = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function SaleLine({ sale }: { sale: MoveSaleRow }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm truncate">{sale.label}</span>
        <span className="text-sm tabular-nums whitespace-nowrap">{money(sale.sale_total)}</span>
      </div>
      <p className="text-xs text-muted-foreground truncate">
        {sale.sale_date ? format(new Date(sale.sale_date), "dd/MM/yyyy") : "—"}
        {sale.asset_number ? ` · ${sale.asset_number}` : ""}
        {sale.serial_number ? ` · SN ${sale.serial_number}` : ""}
        {sale.on_this_invoice ? " · on this invoice" : ""}
      </p>
    </div>
  );
}

// Move Invoice -- re-bill an invoice (same number and date) to a customer and a set
// of that customer's sales. Sales left off go back to Awaiting Invoice, or onto
// another invoice of their own customer. See lib/invoice-move.ts.
export default function MoveInvoiceDialog({
  invoiceId,
  open,
  onOpenChange,
  onMoved,
}: {
  invoiceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMoved: () => void;
}) {
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [options, setOptions] = useState<MoveOptions | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [releaseTo, setReleaseTo] = useState("");
  const [reason, setReason] = useState("");
  const [saveError, setSaveError] = useState("");

  // Fresh state every time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setCustomerId(null); setOptions(null); setSelected(new Set());
    setReleaseTo(""); setReason(""); setSaveError(""); setLoadError("");
  }, [open, invoiceId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      setLoading(true); setLoadError("");
      const qs = customerId ? `?customer_id=${encodeURIComponent(customerId)}` : "";
      const res = await apiFetch(`/api/invoices/${invoiceId}/move${qs}`);
      const json = await res.json().catch(() => ({}));
      if (cancelled) return;
      setLoading(false);
      if (!res.ok) { setLoadError(json.error || "Could not load the invoice."); return; }
      const opts = json as MoveOptions;
      setOptions(opts);
      const forCustomer = customerId || opts.invoice.customer_id;
      if (!customerId && opts.invoice.customer_id) setCustomerId(opts.invoice.customer_id);
      // Start with what's on the invoice already, as far as it belongs to this customer.
      setSelected(new Set(opts.current.filter((s) => s.customer_id === forCustomer).map((s) => s.id)));
    })();
    return () => { cancelled = true; };
  }, [open, invoiceId, customerId]);

  const chosenCustomer = customerId || options?.invoice.customer_id || null;
  // What can go on the invoice: its own sales for this customer, then the customer's un-invoiced ones.
  const choices = useMemo(() => {
    if (!options) return [];
    return [...options.current.filter((s) => s.customer_id === chosenCustomer), ...options.candidates];
  }, [options, chosenCustomer]);
  const takenOff = useMemo(() => (options?.current || []).filter((s) => !selected.has(s.id)), [options, selected]);
  const newTotal = choices.filter((s) => selected.has(s.id)).reduce((a, s) => a + s.sale_total, 0);
  const customerChanging = !!options && chosenCustomer !== options.invoice.customer_id;
  const returned = options?.voided || [];
  const nothingChanges = !!options && !customerChanging && !takenOff.length && !returned.length && !choices.some((s) => selected.has(s.id) && !s.on_this_invoice);

  const toggle = (id: string, on: boolean) => setSelected((prev) => {
    const next = new Set(prev);
    if (on) next.add(id); else next.delete(id);
    return next;
  });

  const { run: save, pending } = useAsyncAction(async () => {
    setSaveError("");
    const res = await apiFetch(`/api/invoices/${invoiceId}/move`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_id: chosenCustomer,
        sale_ids: [...selected],
        release_to_invoice_number: takenOff.length && releaseTo.trim() ? releaseTo.trim() : null,
        reason,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { setSaveError(json.error || "Could not move the invoice."); return; }
    toast.success(
      `Invoice ${json.invoice_number} moved` +
      (json.released ? ` -- ${json.released} sale${json.released === 1 ? "" : "s"} ${json.released_to ? `put on ${json.released_to}` : "back in Awaiting Invoice"}` : "") +
      (json.returned_removed ? ` -- ${json.returned_removed} returned unit${json.returned_removed === 1 ? "" : "s"} taken off` : "")
    );
    onOpenChange(false);
    onMoved();
  });

  const inv = options?.invoice;
  const canSave = !!options && !options.blocked && selected.size > 0 && !!reason.trim() && !nothingChanges && !pending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Move invoice {inv?.invoice_number || ""}</DialogTitle>
          <DialogDescription>
            Bill this invoice to a customer and the sales it really covers. The number and date
            {inv?.invoice_date ? ` (${format(new Date(inv.invoice_date), "dd/MM/yyyy")})` : ""} stay the same; prices,
            payments and stock don&apos;t change.
          </DialogDescription>
        </DialogHeader>

        {loadError && <ErrorBanner message={loadError} />}
        {options?.blocked && <ErrorBanner message={options.blocked} />}

        {options && !options.blocked && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Customer</Label>
              <SearchableCustomerSelect value={chosenCustomer} onChange={(id) => setCustomerId(id)} onCustomerData={() => {}} />
              {customerChanging && (
                <p className="text-xs text-muted-foreground">
                  Now billed to {inv?.customer_name || "—"}. The customer details and place of supply will be taken from the new customer.
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label>Sales on this invoice</Label>
              <div className="rounded-md border divide-y">
                {loading && <p className="p-3 text-sm text-muted-foreground">Loading…</p>}
                {!loading && choices.length === 0 && (
                  <p className="p-3 text-sm text-muted-foreground">This customer has no sales waiting for an invoice.</p>
                )}
                {!loading && choices.map((s) => (
                  <label key={s.id} className="flex items-start gap-2.5 p-2.5 cursor-pointer hover:bg-muted">
                    <Checkbox className="mt-0.5" checked={selected.has(s.id)} onCheckedChange={(v) => toggle(s.id, !!v)} />
                    <SaleLine sale={s} />
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground text-right tabular-nums">New total {money(newTotal)}</p>
            </div>

            {returned.length > 0 && (
              <div className="space-y-1.5">
                <Label>Returned or replaced -- comes off this invoice</Label>
                <div className="rounded-md border divide-y bg-muted/40">
                  {returned.map((s) => (
                    <div key={s.id} className="p-2.5 flex gap-2.5">
                      <SaleLine sale={{ ...s, on_this_invoice: false }} />
                    </div>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  {returned.length === 1 ? "This sale was" : "These sales were"} voided when the laptop came back, but the line stayed on the invoice. Moving takes it off.
                </p>
              </div>
            )}

            {takenOff.length > 0 && (
              <div className="space-y-1.5">
                <Label>Taken off this invoice</Label>
                <div className="rounded-md border divide-y bg-muted/40">
                  {takenOff.map((s) => (
                    <div key={s.id} className="p-2.5 flex gap-2.5">
                      <SaleLine sale={{ ...s, on_this_invoice: false }} />
                    </div>
                  ))}
                </div>
                <Label htmlFor="release-to" className="text-xs font-normal text-muted-foreground">
                  Put {takenOff.length === 1 ? "it" : "them"} on another invoice of {takenOff[0].customer_name || "their customer"} (optional)
                </Label>
                <Input
                  id="release-to"
                  value={releaseTo}
                  onChange={(e) => setReleaseTo(e.target.value)}
                  placeholder="Invoice number, e.g. DBI2026/27-00820 -- blank = back to Awaiting Invoice"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="move-reason">Reason</Label>
              <Textarea id="move-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Zoho number was recorded against the wrong sale" />
            </div>

            {saveError && <ErrorBanner message={saveError} />}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
          {options && !options.blocked && (
            <Button onClick={() => save()} disabled={!canSave} loading={pending}>Move invoice</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
