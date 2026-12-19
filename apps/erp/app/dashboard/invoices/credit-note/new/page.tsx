"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { apiFetch } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorBanner } from "@/components/ErrorBanner";
import { SearchableCustomerSelect } from "@/components/SearchableCustomerSelect";
import AddCustomerDialog from "@/components/AddCustomerDialog";
import RequireOwner from "@/components/RequireOwner";
import { formatCurrency, STATE_CODE_TO_NAME } from "@db/shared";
import { Plus, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";

// New credit note -- against an invoice in the ERP (its lines, all or part), or
// against one issued before the ERP mirrored Zoho (typed in). While the entity
// invoices in Zoho, the note is created in Zoho and its number entered here; once
// the ERP issues invoices, the ERP numbers it. POST /api/credit-notes enforces the
// GST rules (dates, s.34 deadline, never more than invoiced).

type Line = { description: string; hsn_code: string; quantity: string; rate: string; gst_rate: string };
const GST_RATES = ["0", "5", "12", "18", "28", "40"];
const blankLine = (): Line => ({ description: "", hsn_code: "", quantity: "1", rate: "", gst_rate: "18" });
const today = () => new Date().toISOString().slice(0, 10);

function NewCreditNote() {
  const router = useRouter();
  const params = useSearchParams();
  const supabase = useMemo(() => createClient(), []);

  const [source, setSource] = useState<"erp" | "external">("erp");
  const [entities, setEntities] = useState<{ key: string; name: string; state_code: string | null }[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  // Common
  const [creditDate, setCreditDate] = useState(today());
  const [reason, setReason] = useState("");
  const [zohoNumber, setZohoNumber] = useState("");
  const [mode, setMode] = useState<"erp" | "external" | null>(null);

  // Against an ERP invoice
  const [lookup, setLookup] = useState("");
  const [invoice, setInvoice] = useState<any>(null);
  const [items, setItems] = useState<any[]>([]);
  const [qty, setQty] = useState<Record<string, string>>({});

  // Against an invoice not in the ERP
  const [entityKey, setEntityKey] = useState("");
  const [origNumber, setOrigNumber] = useState("");
  const [origDate, setOrigDate] = useState("");
  const [origTotal, setOrigTotal] = useState("");
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [customer, setCustomer] = useState<any>(null);
  const [customerKey, setCustomerKey] = useState(0);
  const [pos, setPos] = useState("");
  const [lines, setLines] = useState<Line[]>([blankLine()]);

  useEffect(() => {
    (async () => {
      const { data } = await supabase.from("business_profiles").select("key, legal_name, state_code, is_gst_registered");
      const gst = (data || []).filter((e: any) => e.is_gst_registered).map((e: any) => ({ key: e.key, name: e.legal_name || e.key, state_code: e.state_code }));
      setEntities(gst);
      if (gst.length === 1) setEntityKey(gst[0].key);
    })();
  }, [supabase]);

  const loadInvoice = useCallback(async (by: { id?: string; number?: string }) => {
    setErr("");
    let q = supabase.from("invoices").select("*").neq("invoice_type", "credit_note").eq("is_deleted", false);
    q = by.id ? q.eq("id", by.id) : q.eq("invoice_number", (by.number || "").trim());
    const { data: inv } = await q.maybeSingle();
    if (!inv) { setInvoice(null); setItems([]); setErr("No invoice with that number in the ERP. If it was issued before the ERP, choose \"Invoice not in the ERP\"."); return; }
    const { data: li } = await supabase.from("invoice_items").select("*").eq("invoice_id", inv.id).order("created_at");
    setInvoice(inv);
    setItems(li || []);
    setQty(Object.fromEntries((li || []).map((l: any) => [l.id, String(Number(l.quantity))])));
    setLookup(inv.invoice_number);
  }, [supabase]);

  useEffect(() => {
    const id = params.get("invoice_id");
    if (id) loadInvoice({ id });
  }, [params, loadInvoice]);

  // Zoho or ERP numbering, for whichever entity the note belongs to.
  const activeEntity = source === "erp" ? invoice?.entity_key : entityKey;
  useEffect(() => {
    setMode(null);
    if (!activeEntity) return;
    apiFetch(`/api/credit-notes?mode_for=${encodeURIComponent(activeEntity)}`)
      .then((r) => r.json()).then((d) => setMode(d.invoicing_mode === "external" ? "external" : "erp")).catch(() => setMode(null));
  }, [activeEntity]);

  // Place of supply follows the customer's GSTIN, else their state, unless typed.
  useEffect(() => {
    if (!customer) return;
    setPos(customer.gst_number?.trim().slice(0, 2) || customer.state_code || "");
  }, [customer]);

  const entityState = entities.find((e) => e.key === activeEntity)?.state_code ?? null;
  const r2 = (n: number) => Math.round(n * 100) / 100;

  // Preview totals the same way the server computes them.
  const preview = useMemo(() => {
    if (source === "erp") {
      let taxable = 0, tax = 0;
      for (const li of items) {
        const q = Math.min(Number(qty[li.id] || 0), Number(li.quantity));
        if (!(q > 0)) continue;
        const ratio = q / Number(li.quantity);
        taxable += q * Number(li.rate);
        tax += (Number(li.cgst_amount) + Number(li.sgst_amount) + Number(li.igst_amount)) * ratio;
      }
      return { taxable: r2(taxable), tax: r2(tax), intra: invoice ? invoice.place_of_supply === entityState : true };
    }
    let taxable = 0, tax = 0;
    for (const l of lines) {
      const t = Number(l.quantity) * Number(l.rate);
      if (!(t > 0)) continue;
      taxable += t; tax += r2(r2(t) * Number(l.gst_rate) / 100);
    }
    return { taxable: r2(taxable), tax: r2(tax), intra: !!entityState && entityState === pos };
  }, [source, items, qty, invoice, lines, pos, entityState]);

  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const submit = async () => {
    setErr("");
    if (!reason.trim()) { setErr("Enter the reason for the credit note."); return; }
    if (mode === "external" && !zohoNumber.trim()) { setErr("Enter the credit note number from Zoho."); return; }
    const body: any = { reason: reason.trim(), credit_note_date: creditDate, credit_note_number: zohoNumber.trim() || undefined };
    if (source === "erp") {
      if (!invoice) { setErr("Find the invoice to credit first."); return; }
      body.invoice_id = invoice.id;
      const full = items.every((li) => Number(qty[li.id] || 0) === Number(li.quantity));
      if (!full) body.items = Object.fromEntries(items.map((li) => [li.id, Number(qty[li.id] || 0)]));
    } else {
      body.original = {
        entity_key: entityKey, invoice_number: origNumber.trim(), invoice_date: origDate, invoice_total: origTotal || null,
        customer_id: customerId, place_of_supply: pos || null,
        lines: lines.filter((l) => l.description.trim() || Number(l.rate) > 0).map((l) => ({
          description: l.description, hsn_code: l.hsn_code, quantity: Number(l.quantity), rate: Number(l.rate), gst_rate: Number(l.gst_rate),
        })),
      };
    }
    setBusy(true);
    try {
      const res = await apiFetch("/api/credit-notes", { method: "POST", body: JSON.stringify(body) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (d?.error_code === "original_in_erp" && d.invoice_id) { setSource("erp"); loadInvoice({ id: d.invoice_id }); }
        setErr(d?.error || "Could not save the credit note.");
        return;
      }
      router.push(`/dashboard/invoices/${d.credit_note.id}`);
    } finally { setBusy(false); }
  };

  const tab = (key: "erp" | "external", label: string) => (
    <button
      type="button"
      onClick={() => { setSource(key); setErr(""); }}
      className={cn("flex-1 rounded-md border px-3 py-2 text-sm text-left", source === key ? "border-primary bg-primary/10 font-medium" : "hover:bg-muted")}
    >
      {label}
    </button>
  );

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold">New credit note</h1>
        <p className="text-sm text-muted-foreground">
          Reduces an invoice already issued. It is reported in GSTR-1 Table 9B for the month it is dated, not the invoice&apos;s month.
        </p>
      </div>

      {err && <ErrorBanner message={err} />}

      <div className="flex flex-col sm:flex-row gap-2">
        {tab("erp", "Invoice in the ERP")}
        {tab("external", "Invoice not in the ERP (issued before it)")}
      </div>

      {source === "erp" ? (
        <section className="space-y-3 rounded-md border p-4">
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[220px]">
              <Label>Invoice number</Label>
              <Input value={lookup} onChange={(e) => setLookup(e.target.value)} placeholder="e.g. DBI2026/27-00783" className="mt-1"
                onKeyDown={(e) => { if (e.key === "Enter") loadInvoice({ number: lookup }); }} />
            </div>
            <Button variant="outline" onClick={() => loadInvoice({ number: lookup })}>Find</Button>
          </div>
          {invoice && (
            <>
              <p className="text-sm">
                <span className="font-medium">{invoice.invoice_number}</span> · {invoice.invoice_date} · {invoice.customer_name}
                {invoice.customer_gst ? ` (${invoice.customer_gst})` : ""} · {formatCurrency(Number(invoice.grand_total))}
              </p>
              <p className="text-xs text-muted-foreground">Quantity to credit per line — leave as invoiced for a full credit, lower it or set 0 for a partial one.</p>
              <div className="rounded-md border divide-y">
                {items.map((li) => (
                  <div key={li.id} className="flex flex-wrap items-center gap-3 p-2 text-sm">
                    <div className="flex-1 min-w-[200px]">
                      <p className="truncate">{li.description}</p>
                      <p className="text-xs text-muted-foreground">HSN {li.hsn_code || "—"} · {Number(li.quantity)} × {formatCurrency(Number(li.rate))} · GST {Number(li.gst_rate)}%</p>
                    </div>
                    <label className="flex items-center gap-1 text-xs text-muted-foreground">
                      Credit qty
                      <Input inputMode="decimal" className="w-20" value={qty[li.id] ?? ""}
                        onChange={(e) => setQty((q) => ({ ...q, [li.id]: e.target.value.replace(/[^0-9.]/g, "") }))} />
                      <span>/ {Number(li.quantity)}</span>
                    </label>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      ) : (
        <section className="space-y-4 rounded-md border p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {entities.length > 1 && (
              <div>
                <Label>Issued by</Label>
                <select value={entityKey} onChange={(e) => setEntityKey(e.target.value)} className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-sm">
                  <option value="">Select</option>
                  {entities.map((e) => <option key={e.key} value={e.key}>{e.name}</option>)}
                </select>
              </div>
            )}
            <div>
              <Label>Original invoice number *</Label>
              <Input value={origNumber} onChange={(e) => setOrigNumber(e.target.value)} placeholder="as printed on the invoice" className="mt-1" />
            </div>
            <div>
              <Label>Original invoice date *</Label>
              <Input type="date" value={origDate} max={today()} onChange={(e) => setOrigDate(e.target.value)} className="mt-1" />
            </div>
            <div>
              <Label>Original invoice total (incl. GST)</Label>
              <Input inputMode="decimal" value={origTotal} onChange={(e) => setOrigTotal(e.target.value.replace(/[^0-9.]/g, ""))}
                placeholder="optional — stops over-crediting" className="mt-1" />
            </div>
          </div>

          <div>
            <Label>Customer *</Label>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <div className="flex-1 min-w-[240px]">
                <SearchableCustomerSelect key={customerKey} value={customerId} onChange={setCustomerId} onCustomerData={setCustomer} />
              </div>
              <AddCustomerDialog onAdd={(created) => {
                setCustomerKey((k) => k + 1);
                if (created?.id) { setCustomerId(created.id); setCustomer(created); }
              }} />
            </div>
            {customer && (
              <p className="text-xs text-muted-foreground mt-1">
                {customer.gst_number ? `GSTIN ${customer.gst_number} — goes to Table 9B (CDNR).` : "No GSTIN — unregistered buyer; a small credit note reduces B2C (Table 7)."}
              </p>
            )}
          </div>

          <div className="max-w-xs">
            <Label>Place of supply (as on the invoice)</Label>
            <select value={pos} onChange={(e) => setPos(e.target.value)} className="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-sm">
              <option value="">Select state</option>
              {Object.entries(STATE_CODE_TO_NAME).sort((a, b) => a[1].localeCompare(b[1])).map(([code, name]) => (
                <option key={code} value={code}>{name} ({code})</option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground mt-1">{preview.intra ? "Same state: CGST + SGST." : "Other state: IGST."}</p>
          </div>

          <div className="space-y-2">
            <Label>Lines being credited (taxable rate, before GST)</Label>
            {lines.map((l, i) => (
              <div key={i} className="rounded-md border p-2 space-y-2">
                <Input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} placeholder="Description, as on the invoice" />
                <div className="flex flex-wrap items-center gap-2">
                  <Input value={l.hsn_code} onChange={(e) => setLine(i, { hsn_code: e.target.value.replace(/\D/g, "").slice(0, 8) })} placeholder="HSN/SAC" className="w-28" inputMode="numeric" />
                  <Input value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value.replace(/[^0-9.]/g, "") })} placeholder="Qty" className="w-20" inputMode="decimal" />
                  <Input value={l.rate} onChange={(e) => setLine(i, { rate: e.target.value.replace(/[^0-9.]/g, "") })} placeholder="Rate" className="w-32" inputMode="decimal" />
                  <select value={l.gst_rate} onChange={(e) => setLine(i, { gst_rate: e.target.value })} className="h-8 rounded-md border border-input bg-background px-2 text-sm">
                    {GST_RATES.map((g) => <option key={g} value={g}>GST {g}%</option>)}
                  </select>
                  <span className="text-sm tabular-nums ml-auto">{formatCurrency(r2(Number(l.quantity) * Number(l.rate) || 0))}</span>
                  {lines.length > 1 && (
                    <Button variant="ghost" size="sm" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label="Remove line">
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, blankLine()])}>
              <Plus className="mr-1 h-4 w-4" /> Add line
            </Button>
          </div>
        </section>
      )}

      <section className="space-y-3 rounded-md border p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label>Credit note date *</Label>
            <Input type="date" value={creditDate} onChange={(e) => setCreditDate(e.target.value)} className="mt-1" />
          </div>
          {mode === "external" && (
            <div>
              <Label>Zoho credit note number *</Label>
              <Input value={zohoNumber} onChange={(e) => setZohoNumber(e.target.value)} placeholder="e.g. CN-00001" maxLength={16} className="mt-1" />
              <p className="text-xs text-muted-foreground mt-1">This entity invoices in Zoho: create the credit note there first, then record its number here.</p>
            </div>
          )}
          {mode === "erp" && (
            <p className="text-sm text-muted-foreground self-end">The ERP will number it from its credit-note series.</p>
          )}
        </div>
        <div>
          <Label>Reason *</Label>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. invoice issued with wrong year; reissued as a new invoice" className="mt-1" />
        </div>
        <div className="rounded-md bg-muted/40 p-3 text-sm space-y-1">
          <div className="flex justify-between"><span>Taxable value credited</span><span className="tabular-nums">{formatCurrency(preview.taxable)}</span></div>
          <div className="flex justify-between">
            <span>{preview.intra ? "CGST + SGST" : "IGST"}</span><span className="tabular-nums">{formatCurrency(preview.tax)}</span>
          </div>
          <div className="flex justify-between font-medium border-t pt-1"><span>Total credit</span><span className="tabular-nums">{formatCurrency(r2(preview.taxable + preview.tax))}</span></div>
        </div>
        <p className="text-xs text-muted-foreground">
          A registered buyer must accept this credit note in the portal&apos;s IMS and reverse the ITC they took; until then your output tax isn&apos;t reduced.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => router.back()} disabled={busy}>Cancel</Button>
          <Button onClick={submit} loading={busy}>Save credit note</Button>
        </div>
      </section>
    </div>
  );
}

export default function NewCreditNotePage() {
  return (
    <RequireOwner>
      <Suspense fallback={<div className="p-4">Loading…</div>}>
        <NewCreditNote />
      </Suspense>
    </RequireOwner>
  );
}
