"use client";

import { useState, useEffect, useCallback, useMemo, useRef, Suspense } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { Loader2, ArrowLeft, X, Pencil, Copy } from "lucide-react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api-client";
import { getCachedListPageSize } from "@/lib/useListPageSize";
import { useIsDesktopViewport } from "@/lib/useIsDesktopViewport";
import { useResizablePaneWidth } from "@/lib/useResizablePaneWidth";
import { useUrlState } from "@/lib/useUrlState";
import { createClient } from "@/lib/supabase/client";
import RequirePageAccess from "@/components/RequirePageAccess";
import { useRole } from "@/lib/auth/useRole";
import { useAsyncAction } from "@/lib/useAsyncAction";
import { StatCardsRow } from "@/components/StatCardsRow";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CustomerSummaryLine } from "@/components/CustomerSummaryLine";
import type { CustomerSummary } from "@/lib/customer-summary";
import { Pagination } from "@/components/Pagination";
import { StatusBadge } from "@/components/StatusBadge";
import { PAYMENT_STATUS_TONES, toneFor } from "@/lib/status-styles";
import { cn } from "@/lib/utils";

// Modal dialogs only render behind a click (gated by a state flag) -- code-split
// out of the initial bundle rather than shipped unconditionally.
const RecordZohoInvoiceDialog = dynamic(() => import("@/components/RecordZohoInvoiceDialog").then(m => m.RecordZohoInvoiceDialog), { ssr: false });
const TradeInDialog = dynamic(() => import("@/components/TradeInDialog").then(m => m.TradeInDialog), { ssr: false });
const BulkEwayBillDialog = dynamic(() => import("@/components/BulkEwayBillDialog").then(m => m.BulkEwayBillDialog), { ssr: false });
const AttachInvoiceFileDialog = dynamic(() => import("@/components/AttachInvoiceFileDialog").then(m => m.AttachInvoiceFileDialog), { ssr: false });
const EditSaleDialog = dynamic(() => import("@/components/EditSaleDialog").then(m => m.EditSaleDialog), { ssr: false });
const CustomerDetailDialog = dynamic(() => import("@/components/CustomerDetailDialog").then(m => m.CustomerDetailDialog), { ssr: false });
const ReasonConfirmDialog = dynamic(() => import("@/components/ReasonConfirmDialog").then(m => m.ReasonConfirmDialog), { ssr: false });
const MoveInvoiceDialog = dynamic(() => import("@/components/MoveInvoiceDialog"), { ssr: false });

const PAYMENT_ACCOUNTS = ["Digitalbluez", "Techtenth", "Cash"];

// Short tag for the list pane -- the account/entity a sale is billed against,
// abbreviated the way the business already refers to these three internally.
const ACCOUNT_ABBREV: Record<string, string> = { Digitalbluez: "DB", Techtenth: "TT", Cash: "CS" };
const accountAbbrev = (account: string | null) => (account ? ACCOUNT_ABBREV[account] ?? account : null);

interface Sale {
  id: string;
  sale_date: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_summary?: CustomerSummary | null;
  asset_number: string | null;
  serial_number: string | null;
  asset_ledger_id: string | null;
  accessory_id: string | null;
  accessory_quantity: number | null;
  repair_job_id: string | null;
  repair_job_number?: string | null;
  repair_description?: string | null;
  sale_base_price: number;
  sale_gst: number;
  sale_total: number;
  sale_type: string;
  payment_status: string;
  amount_paid: number;
  payment_account: string | null;
  sold_by: string | null;
  finalized: boolean;
  is_deleted?: boolean;
  refund_resolution?: { type: 'refund' | 'credit_note'; amount: number; payment_account?: string | null } | null;
  invoice_number: string | null;
  invoice_date: string | null;
  invoice_grand_total?: number | null;
  invoice_id?: string | null;
  original_sold_date?: string | null;
  invoice_mode?: "erp" | "external";
  sku_description?: string | null;
  full_sku_code?: string | null;
  hsn_code?: string | null;
  eway_bill_number?: string | null;
  eway_bill_date?: string | null;
  cpu?: string | null;
  generation?: string | null;
  ram?: string | null;
  ssd?: string | null;
  bundled_accessories_display?: { name: string; quantity: number; unit_price: number; hsn_code?: string | null }[];
  payment_date?: string | null;
  // Present only when the payment was actually split across ≥2 distinct accounts
  // (e.g. part Digitalbluez, part Techtenth) -- see paymentAccountSplitsBySaleId.
  payment_split?: { payment_account: string | null; amount: number }[] | null;
  bundle_children?: { id: string; name: string; quantity: number; sale_total: number }[];
  bundle_parent?: { id: string; label: string } | null;
}

// An asset_number only ever exists once a real PO has been attached (see
// CLAUDE.md) -- a unit can be QC'd/sold entirely by serial_number before
// that happens, and once it does, the serial number is still the physical
// identifier staff read off the unit itself, so both stay visible rather
// than the asset number silently hiding it.
const item = (s: Sale) =>
  s.asset_number
    ? (s.serial_number ? `${s.asset_number} · SN: ${s.serial_number}` : s.asset_number)
    : (s.serial_number ? `SN: ${s.serial_number}` : s.accessory_id ? "Accessory" : s.repair_job_id ? (s.repair_job_number || "Repair") : "—");

function CustomerCell({ sale, onDone, canReassign }: { sale: Sale; onDone: () => void; canReassign: boolean }) {
  const [showDetail, setShowDetail] = useState(false);
  if (!sale.customer_id) return <>{sale.customer_name || "—"}</>;
  return (
    <>
      <button type="button" onClick={() => setShowDetail(true)} className="text-primary underline text-left">
        {sale.customer_name || "—"}
      </button>
      <CustomerSummaryLine summary={sale.customer_summary} />
      {showDetail && (
        <CustomerDetailDialog
          customerId={sale.customer_id}
          onClose={() => setShowDetail(false)}
          onCustomerUpdated={onDone}
          onReassign={canReassign ? async (newCustomerId) => {
            const res = await apiFetch(`/api/sales/${sale.id}`, {
              method: "PATCH",
              body: JSON.stringify({ customer_id: newCustomerId }),
            });
            if (res.ok) {
              setShowDetail(false);
              onDone();
            } else {
              const e = await res.json().catch(() => ({}));
              alert(e.error || "Failed to change customer.");
            }
          } : undefined}
        />
      )}
    </>
  );
}

// Links to the existing per-unit / per-SKU detail pages so the sold item can be
// inspected without leaving a trail of copy-pasted asset numbers into search boxes.
function ItemCell({ sale }: { sale: Sale }) {
  const label = item(sale);
  if (sale.asset_ledger_id) {
    return (
      <Link href={`/dashboard/stock/${sale.asset_ledger_id}`} className="text-primary underline">
        {label}
      </Link>
    );
  }
  if (sale.accessory_id) {
    return (
      <Link href={`/dashboard/accessories/${sale.accessory_id}`} className="text-primary underline">
        {label}
      </Link>
    );
  }
  if (sale.repair_job_id) {
    return (
      <Link href="/dashboard/repair-jobs" className="text-primary underline">
        {label}
      </Link>
    );
  }
  return <>{label}</>;
}

function InvoiceSection({ sale, isOwner, onDone }: { sale: Sale; isOwner: boolean; onDone: () => void }) {
  const [showZohoDialog, setShowZohoDialog] = useState(false);
  const [showAttachDialog, setShowAttachDialog] = useState(false);
  const [showRemoveDialog, setShowRemoveDialog] = useState(false);
  const [removeErr, setRemoveErr] = useState("");
  // A split-payment sale (part into this entity, part elsewhere) can be invoiced
  // for just the portion credited here, rather than the sale's full total -- see
  // amountOverride in lib/invoice-finalize.ts. Picking an amount is a separate
  // step from the plain one-click path below, only ever shown when there's an
  // actual split to choose from.
  const [pickingAmount, setPickingAmount] = useState(false);
  const isExternal = sale.invoice_mode === "external";
  const { run: generateInvoice, pending: generating } = useAsyncAction(async (invoiceAmount?: number) => {
    const res = await apiFetch(`/api/sales/${sale.id}/finalize`, {
      method: "POST",
      body: JSON.stringify(invoiceAmount != null ? { invoice_amount: invoiceAmount } : {}),
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      alert(e.error || "Failed to generate invoice.");
    } else {
      setPickingAmount(false);
      onDone();
    }
  });

  const handleRemoveFromInvoice = async (reason: string) => {
    setRemoveErr("");
    const res = await apiFetch(`/api/invoices/${sale.invoice_id}/items/${sale.id}`, {
      method: "DELETE",
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      setRemoveErr(e.error || "Failed to remove from invoice.");
      throw new Error(e.error || "Failed to remove from invoice.");
    }
    setShowRemoveDialog(false);
    onDone();
  };

  return (
    <>
      {sale.finalized ? (
        <span className="text-success inline-flex flex-col gap-0.5">
          <span className="inline-flex items-center gap-1.5">
            ✓{" "}
            {/* Jump straight to the invoice to edit it (e.g. add a custom
                shipping-charge line) instead of having to find it again by
                number in the standalone Invoices list. */}
            {sale.invoice_id ? (
              <Link href={`/dashboard/invoices/${sale.invoice_id}`} className="underline">
                {sale.invoice_number}
              </Link>
            ) : (
              sale.invoice_number
            )}
            {/* Only Zoho-recorded invoices can be missing their PDF -- an ERP-generated
                one always has its own rendered PDF via /api/invoices/[id]/pdf. */}
            {isExternal && isOwner && sale.invoice_id && (
              <Button variant="link" size="sm" onClick={() => setShowAttachDialog(true)} className="text-primary text-xs">
                File
              </Button>
            )}
            {isOwner && sale.invoice_id && (
              <button
                type="button"
                title="Remove this item from the invoice (e.g. it was checked into the invoice by mistake)"
                onClick={() => { setRemoveErr(""); setShowRemoveDialog(true); }}
                className="text-muted-foreground hover:text-destructive"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </span>
          {sale.invoice_date && (
            <span className="text-muted-foreground text-xs">
              {new Date(sale.invoice_date).toLocaleDateString()}
            </span>
          )}
        </span>
      ) : sale.is_deleted ? (
        <span className="text-muted-foreground text-xs inline-flex flex-col gap-0.5">
          Voided -- not invoiceable
          {sale.refund_resolution && (
            <span>
              {sale.refund_resolution.type === "refund"
                ? `Refunded ₹${sale.refund_resolution.amount.toFixed(2)}${sale.refund_resolution.payment_account ? ` via ${sale.refund_resolution.payment_account}` : ""}`
                : `₹${sale.refund_resolution.amount.toFixed(2)} credit note issued`}
            </span>
          )}
        </span>
      ) : !isOwner ? (
        <span className="text-muted-foreground text-xs">Awaiting invoice</span>
      ) : isExternal ? (
        <Button variant="link" size="sm" onClick={() => setShowZohoDialog(true)} className="text-warning text-xs" title="This entity is issuing invoices in Zoho during the transition">
          Record Zoho Invoice #
        </Button>
      ) : sale.payment_split && !pickingAmount ? (
        <Button variant="link" size="sm" onClick={() => setPickingAmount(true)} className="text-warning text-xs inline-flex items-center gap-1">
          Generate Invoice
        </Button>
      ) : sale.payment_split && pickingAmount ? (
        <div className="flex flex-col items-start gap-1.5 text-xs">
          <span className="text-muted-foreground">Payment was split -- invoice which amount?</span>
          {sale.payment_split.map((p, i) => (
            <Button
              key={i}
              variant="outline"
              size="sm"
              disabled={generating}
              onClick={() => generateInvoice(p.amount)}
              className="text-xs inline-flex items-center gap-1"
            >
              {generating && <Loader2 className="size-3 animate-spin" />}
              ₹{p.amount.toFixed(2)} only ({p.payment_account || "Unspecified"})
            </Button>
          ))}
          <div className="flex items-center gap-2">
            <Button variant="link" size="sm" disabled={generating} onClick={() => generateInvoice()} className="text-warning text-xs p-0 h-auto">
              Full ₹{sale.sale_total.toFixed(2)} anyway
            </Button>
            <Button variant="ghost" size="sm" disabled={generating} onClick={() => setPickingAmount(false)} className="text-xs p-0 h-auto">
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="link" size="sm" onClick={() => generateInvoice()} disabled={generating} className="text-warning text-xs inline-flex items-center gap-1">
          {generating && <Loader2 className="size-3 animate-spin" />}
          Generate Invoice
        </Button>
      )}
      {showZohoDialog && (
        <RecordZohoInvoiceDialog saleIds={[sale.id]} onClose={() => setShowZohoDialog(false)} onRecorded={onDone} />
      )}
      {showAttachDialog && sale.invoice_id && (
        <AttachInvoiceFileDialog
          invoiceId={sale.invoice_id}
          invoiceNumber={sale.invoice_number}
          onClose={() => setShowAttachDialog(false)}
          onAttached={onDone}
        />
      )}
      {showRemoveDialog && (
        <ReasonConfirmDialog
          open={showRemoveDialog}
          onOpenChange={(o) => !o && setShowRemoveDialog(false)}
          title="Remove this item from the invoice?"
          description={`This un-invoices the sale -- it stays intact and becomes available again to invoice separately later. The invoice's totals are recomputed from its remaining items. Refused if this is the invoice's only item.`}
          confirmLabel="Remove Item"
          error={removeErr}
          onConfirm={handleRemoveFromInvoice}
        />
      )}
    </>
  );
}

// The most recent sale_payments installment's date (see /api/sales's
// latestPaymentDatesBySaleId) -- clicking it opens Edit Sale's payment list, which
// has its own per-payment editable date field (owner-only), rather than duplicating
// a second date-edit control here.
function PaymentDateField({ sale, canEditSale, onDone }: { sale: Sale; canEditSale: boolean; onDone: () => void }) {
  const [showEdit, setShowEdit] = useState(false);
  if (!sale.payment_date) return <>—</>;
  return (
    <>
      {canEditSale ? (
        <button type="button" onClick={() => setShowEdit(true)} className="text-primary underline">
          {sale.payment_date.slice(0, 10)}
        </button>
      ) : (
        sale.payment_date.slice(0, 10)
      )}
      {showEdit && <EditSaleDialog saleId={sale.id} onClose={() => setShowEdit(false)} onSaved={onDone} />}
    </>
  );
}

// Not every sale needs an e-way bill (only GST goods movement above the
// threshold) -- a quiet, optional field filled in after the fact once the
// bill is raised, rather than something required at sale entry.
function EwayBillField({ sale, canEditSale, onDone }: { sale: Sale; canEditSale: boolean; onDone: () => void }) {
  const [editing, setEditing] = useState(false);
  const [number, setNumber] = useState("");
  const [date, setDate] = useState("");
  const [err, setErr] = useState("");

  const { run: save, pending: saving } = useAsyncAction(async () => {
    setErr("");
    const res = await apiFetch(`/api/sales/${sale.id}`, {
      method: "PATCH",
      body: JSON.stringify({ eway_bill_number: number.trim() || null, eway_bill_date: date || null }),
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      setErr(e.error || "Failed to save.");
      throw new Error(e.error || "Failed to save.");
    }
    setEditing(false);
    onDone();
  });

  if (editing) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <Input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="E-way bill number" className="h-8 w-40" />
        <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-8 w-36" />
        <Button size="sm" onClick={() => save()} disabled={saving} loading={saving}>Save</Button>
        <Button size="sm" variant="outline" onClick={() => setEditing(false)} disabled={saving}>Cancel</Button>
        {err && <span className="text-destructive text-xs">{err}</span>}
      </div>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      {sale.eway_bill_number || sale.eway_bill_date ? (
        <>
          {sale.eway_bill_number || "—"}
          {sale.eway_bill_date && ` · dated ${sale.eway_bill_date.slice(0, 10)}`}
        </>
      ) : (
        <span className="text-muted-foreground">Not set</span>
      )}
      {canEditSale && (
        <button
          type="button"
          title="Edit e-way bill"
          onClick={() => { setNumber(sale.eway_bill_number || ""); setDate(sale.eway_bill_date || ""); setErr(""); setEditing(true); }}
          className="text-muted-foreground hover:text-foreground"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
      )}
    </span>
  );
}

// The customer's old laptop taken as part-payment on this sale (upgrade), if
// any -- with the buyback slip, and the button to add one. Settled amounts
// already show under "Received Into" as the "Trade-in" account.
function SaleTradeIns({ sale, onDone }: { sale: Sale; onDone: () => void }) {
  const { hasPageAccess } = useRole();
  const [rows, setRows] = useState<any[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [savedOne, setSavedOne] = useState(false);
  const load = useCallback(async () => {
    const res = await apiFetch(`/api/trade-ins?sale_id=${sale.id}`);
    setRows(res.ok ? await res.json() : []);
  }, [sale.id]);
  useEffect(() => { load(); }, [load]);
  const canAdd = hasPageAccess(["live_stock", "new_entry", "sales"]);
  return (
    <div className="space-y-1">
      {(rows || []).map((t) => (
        <div key={t.id} className="flex items-baseline justify-between gap-2">
          <span>
            {t.trade_in_number}: {t.asset?.sku_master?.sku_description || "old unit"}
            <span className="text-muted-foreground"> ({t.asset?.serial_number})</span>
          </span>
          <span className="whitespace-nowrap">
            <span className="tabular-nums">₹{Number(t.value).toFixed(2)}</span>
            {" · "}
            <Link href={`/dashboard/trade-ins/${t.id}/slip`} target="_blank" className="text-primary underline">Slip</Link>
          </span>
        </div>
      ))}
      {rows && rows.length === 0 && !canAdd && <span className="text-muted-foreground">None</span>}
      {canAdd && (
        <Button variant="link" size="sm" onClick={() => setAdding(true)} className="text-primary text-xs p-0 h-auto">
          {rows && rows.length ? "Add another trade-in" : "Customer gave an old laptop? Add trade-in"}
        </Button>
      )}
      {adding && (
        <TradeInDialog
          sale={{ id: sale.id, customer_name: sale.customer_name, sale_total: sale.sale_total, amount_paid: sale.amount_paid, payment_account: sale.payment_account }}
          // The ledger refreshes once the dialog closes, so its "saved / print
          // slip" step isn't unmounted by the reload.
          onClose={() => { setAdding(false); if (savedOne) { setSavedOne(false); onDone(); } }}
          onSaved={() => { setSavedOne(true); load(); }}
        />
      )}
    </div>
  );
}

// The Replacement Job this sale belongs to (GET /api/sales/[id]/replacement): on
// the new laptop's sale, which laptop went back, what it was sold for, how much
// was carried over and how much the customer topped up; on the old laptop's
// voided sale, what replaced it. Plus what the old invoice still needs for GST --
// a replacement voids the old sale but never touches its invoice.
type ReplacementInfo = {
  role: "new" | "old";
  job: { id: string; job_number: string; job_date: string | null; problem_description: string | null };
  old_unit: { own_stock: boolean; serial_number: string | null; description: string | null };
  new_unit: { serial_number: string | null; description: string | null };
  old_sale: ReplacementSale | null;
  new_sale: ReplacementSale | null;
  old_paid_on: string | null;
  carried_over: number;
  top_ups: { amount: number; date: string; payment_account: string | null }[];
  top_up_total: number;
  balance_due: number;
  price_difference: number | null;
  gst_difference: number | null;
  old_invoice_filed: boolean;
  old_line_on_invoice: boolean;
  credit_notes: { id: string; number: string; date: string; total: number }[];
  gst_action: "credit_note_needed" | "credited" | "same_invoice" | "free_swap" | "old_not_invoiced" | "not_gst" | "no_old_sale";
};
type ReplacementSale = {
  id: string; sale_date: string | null; original_sold_date: string | null;
  base: number; gst: number; total: number; amount_paid: number; is_deleted: boolean;
  invoice: { id: string | null; number: string; date: string | null } | null;
};

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const unitLabel = (u: { description: string | null; serial_number: string | null }) =>
  [u.description || "Laptop", u.serial_number ? `(SN ${u.serial_number})` : null].filter(Boolean).join(" ");

function SaleReplacement({ sale, isOwner, onDone }: { sale: Sale; isOwner: boolean; onDone: () => void }) {
  const [info, setInfo] = useState<ReplacementInfo | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const load = useCallback(async () => {
    setInfo(null);
    if (!sale.asset_ledger_id) return;
    const res = await apiFetch(`/api/sales/${sale.id}/replacement`);
    if (!res.ok) return;
    const json = await res.json().catch(() => ({}));
    setInfo(json.replacement || null);
  }, [sale.id, sale.asset_ledger_id]);
  useEffect(() => { load(); }, [load]);
  if (!info) return null;

  const o = info.old_sale;
  const n = info.new_sale;
  const oldInv = o?.invoice;
  const jobLink = (
    <Link href="/dashboard/replacement-jobs" className="text-primary underline">
      {info.job.job_number}
    </Link>
  );

  // What the old laptop's invoice still needs -- worded for the owner, who acts on it.
  let gst: { tone: "warn" | "ok" | "info"; text: React.ReactNode; actions?: React.ReactNode } | null = null;
  const invNo = oldInv?.number || "the old invoice";
  if (info.gst_action === "credit_note_needed") {
    gst = info.old_invoice_filed
      ? {
          tone: "warn",
          text: <>{invNo} still bills the old laptop and its month is already filed. Issue a credit note for it, then invoice the new laptop at its full price.</>,
        }
      : {
          tone: "warn",
          text: <>{invNo} still bills the old laptop. Its month is not filed yet, so you can re-bill it to the new laptop: change it in Zoho, then use Move invoice here (same number and date). Or issue a credit note and invoice the new laptop on its own.</>,
        };
    if (isOwner && oldInv?.id) {
      gst.actions = (
        <>
          {!info.old_invoice_filed && n && !n.invoice && (
            <Button variant="outline" size="sm" onClick={() => setMoveOpen(true)}>Move {invNo} to the new laptop</Button>
          )}
          <Button variant="outline" size="sm" asChild>
            <Link href={`/dashboard/invoices/credit-note/new?invoice_id=${oldInv.id}`}>Create credit note</Link>
          </Button>
        </>
      );
    }
  } else if (info.gst_action === "same_invoice") {
    gst = info.old_line_on_invoice
      ? {
          tone: "warn",
          text: <>{invNo} now bills the new laptop, but the returned laptop&apos;s line is still on it too, so the invoice is overstated by {inr(o?.total || 0)}. Use Move invoice to take it off{info.old_invoice_filed ? " (its month is filed, so it needs unlocking or a credit note instead)" : ""}.</>,
          actions: isOwner && oldInv?.id && !info.old_invoice_filed
            ? <Button variant="outline" size="sm" onClick={() => setMoveOpen(true)}>Fix {invNo}</Button>
            : undefined,
        }
      : { tone: "ok", text: <>{invNo} was re-billed to the new laptop.</> };
  } else if (info.gst_action === "credited") {
    gst = {
      tone: "ok",
      text: <>Credit note {info.credit_notes.map((c) => `${c.number} (${c.date})`).join(", ")} issued against {invNo}.{n && !n.invoice ? " Invoice the new laptop at its full price." : ""}</>,
    };
  } else if (info.gst_action === "free_swap") {
    gst = { tone: "info", text: <>Free like-for-like swap: {invNo} normally stays as it is, with no new bill. Confirm with your CA.</> };
  } else if (info.gst_action === "old_not_invoiced") {
    gst = { tone: "info", text: <>The old sale was never invoiced, so invoice only the new laptop.</> };
  }

  return (
    <>
      {info.role === "new" ? (
        <Field label="Replaced">
          <div className="space-y-1">
            <div>
              {jobLink}
              {info.job.job_date && <span className="text-muted-foreground"> · {info.job.job_date}</span>}
              {info.job.problem_description && <span className="text-muted-foreground"> · {info.job.problem_description}</span>}
            </div>
            <div>
              Old laptop: {info.old_unit.own_stock && info.old_unit.serial_number ? (
                <Link href={`/dashboard/sales?q=${encodeURIComponent(info.old_unit.serial_number)}&voided=1`} className="text-primary underline">
                  {unitLabel(info.old_unit)}
                </Link>
              ) : unitLabel(info.old_unit)}
              {!info.old_unit.own_stock && <span className="text-muted-foreground"> · customer&apos;s own device</span>}
            </div>
            {o && (
              <>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-muted-foreground">
                    Old price{o.sale_date ? ` · sold ${(o.original_sold_date || o.sale_date).slice(0, 10)}` : ""}{oldInv ? ` · ${oldInv.number}` : ""}
                  </span>
                  <span className="tabular-nums whitespace-nowrap">
                    {o.gst > 0 ? `${inr(o.base)} + ${inr(o.gst)} GST = ` : ""}{inr(o.total)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-muted-foreground">Carried over{info.old_paid_on ? ` · paid ${info.old_paid_on}` : ""}</span>
                  <span className="tabular-nums">{inr(info.carried_over)}</span>
                </div>
              </>
            )}
            {info.top_ups.length > 0 ? info.top_ups.map((t, i) => (
              <div key={i} className="flex items-baseline justify-between gap-2">
                <span className="text-muted-foreground">Top-up · {t.date}{t.payment_account ? ` · ${t.payment_account}` : ""}</span>
                <span className="tabular-nums">{inr(t.amount)}</span>
              </div>
            )) : (
              <div className="text-muted-foreground">No top-up paid</div>
            )}
            {info.balance_due > 0.5 && (
              <div className="flex items-baseline justify-between gap-2 text-warning">
                <span>Still due</span>
                <span className="tabular-nums">{inr(info.balance_due)}</span>
              </div>
            )}
            {info.price_difference != null && (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-muted-foreground">Difference (new − old)</span>
                <span className="tabular-nums">
                  {inr(info.price_difference)}
                  {info.gst_difference ? <span className="text-muted-foreground"> · GST {inr(info.gst_difference)}</span> : null}
                </span>
              </div>
            )}
          </div>
        </Field>
      ) : (
        <Field label="Replaced By">
          <div className="space-y-1">
            <div>
              {jobLink}
              {info.job.job_date && <span className="text-muted-foreground"> · {info.job.job_date}</span>}
            </div>
            <div>
              {info.new_unit.serial_number ? (
                <Link href={`/dashboard/sales?q=${encodeURIComponent(info.new_unit.serial_number)}`} className="text-primary underline">
                  {unitLabel(info.new_unit)}
                </Link>
              ) : unitLabel(info.new_unit)}
              {n && <span className="tabular-nums"> · {inr(n.total)}</span>}
            </div>
            {info.top_up_total > 0 && (
              <div className="text-muted-foreground">Top-up paid: <span className="tabular-nums">{inr(info.top_up_total)}</span></div>
            )}
          </div>
        </Field>
      )}
      {gst && (
        <Field label="GST">
          <div className="space-y-1.5">
            <p className={cn(gst.tone === "warn" ? "text-warning" : gst.tone === "ok" ? "text-success" : "text-muted-foreground")}>{gst.text}</p>
            {gst.actions && <div className="flex flex-wrap gap-2">{gst.actions}</div>}
          </div>
        </Field>
      )}
      {moveOpen && oldInv?.id && (
        <MoveInvoiceDialog
          invoiceId={oldInv.id}
          open={moveOpen}
          onOpenChange={setMoveOpen}
          onMoved={() => { load(); onDone(); }}
        />
      )}
    </>
  );
}

// One field in the detail pane's label/value grid -- keeps every row's spacing
// and label styling consistent without repeating the wrapper markup.
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="py-2.5 border-b border-border grid grid-cols-3 gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="col-span-2">{children}</span>
    </div>
  );
}

// Right-pane detail view -- everything the old wide table's columns showed for
// one sale, now laid out as a single record instead of a table row, matching an
// email/Zoho-Invoices-style reading pane.
function SaleDetailPane({ sale, isOwner, canEditSale, onDone, onBack }: {
  sale: Sale;
  isOwner: boolean;
  canEditSale: boolean;
  onDone: () => void;
  onBack: () => void;
}) {
  const [showEdit, setShowEdit] = useState(false);
  const cpuPart = sale.cpu ? `${sale.generation ? `${sale.generation} Gen ` : ""}${sale.cpu}` : null;
  const specParts = [cpuPart, sale.ram, sale.ssd].filter(Boolean);

  return (
    <div className={cn("flex flex-col h-full", sale.is_deleted && "opacity-60")}>
      <div className="flex items-start justify-between gap-3 p-4 border-b border-border">
        <div className="min-w-0">
          <button type="button" onClick={onBack} className="md:hidden mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground">
            <ArrowLeft className="size-4" /> Back to list
          </button>
          <h2 className="text-lg font-semibold text-foreground truncate">
            <CustomerCell sale={sale} onDone={onDone} canReassign={canEditSale} />
          </h2>
          <p className="text-sm text-muted-foreground mt-0.5"><ItemCell sale={sale} /></p>
          {/* A stable, pastable reference for support/investigation -- so a
              specific sale can be handed off by its id instead of describing
              it ("that laptop sold to X last week"). Search also matches a
              pasted id directly (see buildFilterParams/api/sales's id.eq
              clause). */}
          <button
            type="button"
            onClick={() => { navigator.clipboard.writeText(sale.id); toast.success("Sale ID copied."); }}
            title="Click to copy the full Sale ID"
            className="mt-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground font-mono"
          >
            <Copy className="h-3 w-3" /> {sale.id.slice(0, 8)}
          </button>
        </div>
        <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
          <span className="text-xl font-semibold tabular-nums text-foreground">₹{sale.sale_total?.toFixed(2)}</span>
          <div className="flex items-center gap-1.5">
            <StatusBadge tone={toneFor(PAYMENT_STATUS_TONES, sale.payment_status)}>{sale.payment_status}</StatusBadge>
            <StatusBadge tone={sale.is_deleted ? "danger" : sale.finalized ? "success" : "warning"}>
              {sale.is_deleted ? "Voided" : sale.finalized ? "Invoiced" : "Invoice Pending"}
            </StatusBadge>
          </div>
          {canEditSale && (
            <Button variant="link" size="sm" onClick={() => setShowEdit(true)} className="text-primary text-xs">
              Edit Sale
            </Button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <Field label="Sold Date">
          {sale.original_sold_date ? (
            <>
              {sale.original_sold_date.slice(0, 10)}
              <span className="text-muted-foreground"> · Replaced {sale.sale_date?.slice(0, 10)}</span>
            </>
          ) : (
            sale.sale_date?.slice(0, 10)
          )}
        </Field>
        <Field label="Payment Date"><PaymentDateField sale={sale} canEditSale={canEditSale} onDone={onDone} /></Field>
        <Field label="Description">
          {sale.sku_description || sale.full_sku_code || sale.repair_description || "—"}
          {sale.sku_description && sale.full_sku_code && (
            <span className="text-muted-foreground"> · {sale.full_sku_code}</span>
          )}
          {specParts.length > 0 && (
            <span className="text-muted-foreground"> · {specParts.join(" / ")}</span>
          )}
          {sale.accessory_id && (sale.accessory_quantity ?? 1) > 1 && (
            <span className="text-muted-foreground"> · Qty {sale.accessory_quantity}</span>
          )}
        </Field>
        {sale.hsn_code && <Field label="HSN Code">{sale.hsn_code}</Field>}
        {/* Previously invisible anywhere in this pane -- repair_job_number was
            only ever used as item()'s last-resort label, which never actually
            fires once a sale has a serial_number (now the common case for a
            repair-derived part, see the customer_device_serial backfill). */}
        {sale.repair_job_number && (
          <Field label="Repair Job">
            <Link href="/dashboard/repair-jobs" className="text-primary underline">
              {sale.repair_job_number}
            </Link>
          </Field>
        )}
        <Field label="Price">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
            <span>Base: <span className="tabular-nums font-medium">₹{(sale.sale_base_price ?? 0).toFixed(2)}</span></span>
            <span>
              GST:{" "}
              <span className="tabular-nums font-medium">
                {sale.payment_account === "Cash" || sale.payment_account === "Techtenth" ? "-" : `₹${(sale.sale_gst ?? 0).toFixed(2)}`}
              </span>
            </span>
            <span>Total: <span className="tabular-nums font-medium">₹{(sale.sale_total ?? 0).toFixed(2)}</span></span>
            {sale.accessory_id && (sale.accessory_quantity ?? 1) > 1 && (
              <span className="text-muted-foreground">
                (₹{((sale.sale_base_price ?? 0) / (sale.accessory_quantity || 1)).toFixed(2)} × {sale.accessory_quantity})
              </span>
            )}
          </div>
          {/* The invoice's own grand_total can exceed this sale's own
              sale_total -- e.g. a shipping/custom charge added at the invoice
              level (see Edit Sale's "Add Charge to Invoice") that has no
              counterpart on the sale itself. Surfaced here so that extra
              charge isn't invisible from the ledger. */}
          {sale.invoice_grand_total != null && Math.abs(sale.invoice_grand_total - sale.sale_total) > 0.5 && (
            <div className="text-muted-foreground text-xs mt-0.5">
              Invoice total: ₹{sale.invoice_grand_total.toFixed(2)} (includes charges beyond this item)
            </div>
          )}
        </Field>
        <Field label="E-way Bill"><EwayBillField sale={sale} canEditSale={canEditSale} onDone={onDone} /></Field>
        {sale.bundle_parent && (
          <Field label="Sold With">{sale.bundle_parent.label}</Field>
        )}
        {sale.bundle_children && sale.bundle_children.length > 0 && (
          <Field label="Also on this sale">
            <div className="space-y-0.5">
              {sale.bundle_children.map((c) => (
                <div key={c.id} className="flex items-baseline justify-between gap-2">
                  <span>{c.name}{c.quantity > 1 ? ` ×${c.quantity}` : ""}</span>
                  <span className="tabular-nums text-muted-foreground whitespace-nowrap">{c.sale_total > 0 ? `₹${c.sale_total.toFixed(2)}` : "Free"}</span>
                </div>
              ))}
            </div>
          </Field>
        )}
        {sale.bundled_accessories_display && sale.bundled_accessories_display.length > 0 && (
          <Field label="Bundled Accessories">
            <div className="space-y-0.5">
              {sale.bundled_accessories_display.map((b, i) => (
                <div key={i} className="flex items-baseline justify-between gap-2">
                  <span>
                    {b.name}{b.quantity > 1 ? ` ×${b.quantity}` : ""}
                    {b.hsn_code && <span className="text-muted-foreground text-xs"> (HSN {b.hsn_code})</span>}
                  </span>
                  <span className="tabular-nums text-muted-foreground whitespace-nowrap">
                    {b.unit_price > 0 ? `₹${(b.unit_price * b.quantity).toFixed(2)}` : "Free"}
                  </span>
                </div>
              ))}
            </div>
          </Field>
        )}
        <Field label="Amount Paid"><span className="tabular-nums">₹{sale.amount_paid?.toFixed(2)}</span></Field>
        <Field label="Received Into">
          {sale.payment_split ? (
            <div className="space-y-0.5">
              <span className="text-warning text-xs font-medium">Split across accounts</span>
              {sale.payment_split.map((p, i) => (
                <div key={i} className="flex items-baseline justify-between gap-2">
                  <span>{p.payment_account || "Unspecified"}</span>
                  <span className="tabular-nums text-muted-foreground">₹{p.amount.toFixed(2)}</span>
                </div>
              ))}
            </div>
          ) : (
            sale.payment_account || "—"
          )}
        </Field>
        <SaleReplacement sale={sale} isOwner={isOwner} onDone={onDone} />
        {!sale.is_deleted && <Field label="Trade-in"><SaleTradeIns sale={sale} onDone={onDone} /></Field>}
        <Field label="Sold By">{sale.sold_by || "—"}</Field>
        <Field label="Invoice"><InvoiceSection sale={sale} isOwner={isOwner} onDone={onDone} /></Field>
      </div>

      {showEdit && <EditSaleDialog saleId={sale.id} onClose={() => setShowEdit(false)} onSaved={onDone} />}
    </div>
  );
}

// Left-pane list block -- deliberately just the 4 fields the user scans a ledger
// by (customer, serial/asset, sold date, status), matching an email-client /
// Zoho-Invoices-style list row. Everything else lives in the detail pane.
function SaleListItem({ sale, active, selectable, checked, onToggleCheck, onOpen }: {
  sale: Sale;
  active: boolean;
  selectable: boolean;
  checked: boolean;
  onToggleCheck: () => void;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "w-full text-left px-3 py-2.5 border-b border-border flex items-start gap-2.5 transition-colors",
        active ? "bg-primary/10" : "hover:bg-muted",
        sale.is_deleted && "opacity-50"
      )}
    >
      {selectable && (
        <span onClick={(e) => e.stopPropagation()} className="pt-0.5">
          <Checkbox checked={checked} onCheckedChange={onToggleCheck} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-medium text-sm text-foreground truncate">{sale.customer_name || "—"}</span>
          <span className="text-sm font-medium tabular-nums whitespace-nowrap text-foreground">₹{sale.sale_total?.toFixed(2)}</span>
        </div>
        {sale.customer_summary?.contact_person && (
          <p className="text-xs text-muted-foreground truncate">{sale.customer_summary.contact_person}</p>
        )}
        <div className="flex items-baseline justify-between gap-2 mt-1">
          <p className="text-xs text-muted-foreground truncate">
            {item(sale)}
            {sale.accessory_id && (sale.accessory_quantity ?? 1) > 1 && <span> ×{sale.accessory_quantity}</span>}
            {sale.bundle_parent && <span> · with {sale.bundle_parent.label}</span>}
            {sale.bundle_children && sale.bundle_children.length > 0 && <span> · +{sale.bundle_children.length} accessor{sale.bundle_children.length === 1 ? "y" : "ies"}</span>}
            {/* A stable, pastable reference for support/investigation --
                full id + copy button is in the detail pane; this is just
                enough to recognize/distinguish rows at a glance. */}
            <span className="font-mono"> · {sale.id.slice(0, 8)}</span>
          </p>
          <div className="flex items-center gap-1.5 shrink-0">
            {accountAbbrev(sale.payment_account) && (
              <span className="text-[10px] font-semibold tracking-wide px-1.5 py-0.5 rounded bg-muted text-muted-foreground" title={sale.payment_account ?? undefined}>
                {accountAbbrev(sale.payment_account)}
              </span>
            )}
            <StatusBadge tone={toneFor(PAYMENT_STATUS_TONES, sale.payment_status)}>{sale.payment_status}</StatusBadge>
            <StatusBadge tone={sale.is_deleted ? "danger" : sale.finalized ? "success" : "warning"}>
              {sale.is_deleted ? "Voided" : sale.finalized ? "Invoiced" : "Pending"}
            </StatusBadge>
            <span
              className="text-xs text-muted-foreground whitespace-nowrap"
              title={sale.original_sold_date ? `Originally sold ${sale.original_sold_date.slice(0, 10)}, replaced ${sale.sale_date?.slice(0, 10)}` : undefined}
            >
              {(sale.original_sold_date || sale.sale_date)?.slice(0, 10)}
              {sale.original_sold_date && <sup className="ml-0.5">R</sup>}
            </span>
          </div>
        </div>
      </div>
    </button>
  );
}

// This page has its own page-size dropdown (a self-service override on top of
// the global default below) -- 25 stays an option for anyone who prefers a
// shorter list here specifically.
const PAGE_SIZE_OPTIONS = [25, 50, 100];

function SalesLedgerPage() {
  const { isOwner, canEditPage } = useRole();
  const canEditSale = isOwner || canEditPage("sales") || canEditPage("live_stock");
  const [sales, setSales] = useState<Sale[]>([]);
  const [total, setTotal] = useState(0);
  // Each of these filter/search fields is synced to the URL via useUrlState
  // (lib/useUrlState.ts) instead of plain useState, so the browser's Back
  // button undoes one filter change at a time (an instant-apply control
  // pushes its own history entry; typing settles via `replace` then pushes
  // once as a single entry when it stops) instead of creating zero history
  // entries at all, which is what let Back skip past every filter change in
  // one jump straight out of the page.
  const [pageStr, setPageUrl] = useUrlState("page", "1");
  const page = Number(pageStr) || 1;
  const setPage = useCallback((n: number) => setPageUrl(String(n), "push"), [setPageUrl]);
  // Seeded from the global "rows per page" setting (Settings > List Page Size)
  // instead of a hardcoded 25 -- the dropdown below still lets this one page be
  // overridden locally. Not URL-synced -- a display density preference, not a
  // filter someone expects Back to undo.
  const [pageSize, setPageSize] = useState(() => getCachedListPageSize());
  // searchInput updates on every keystroke (so the box feels responsive); search only
  // catches up 300ms after typing stops, and is what actually drives fetchSales below --
  // without this, every keystroke fired its own full /api/sales request (each doing
  // several sequential DB round trips server-side over the full sales table), which
  // piled up overlapping in-flight requests and was the real cause of "search is slow /
  // sometimes errors" here. Same fix already applied to StockView.tsx's search box.
  // The same 300ms settle now also pushes one URL/history entry via useUrlState's
  // debounce, instead of a bare setState with no history entry at all.
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearchUrl] = useUrlState("q", "", { debounceMs: 300 });
  useEffect(() => {
    setSearchUrl(searchInput, "replace");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);
  // Keep searchInput in sync when `search` changes from outside typing (Back/
  // Forward/refresh, or clearing via setSearchInput("") below).
  useEffect(() => { setSearchInput(search); }, [search]);
  const [paymentFilter, setPaymentFilterUrl] = useUrlState("payment", "");
  const setPaymentFilter = useCallback((v: string) => setPaymentFilterUrl(v, "push"), [setPaymentFilterUrl]);
  const [receivedIntoFilter, setReceivedIntoFilterUrl] = useUrlState("received_into", "");
  const setReceivedIntoFilter = useCallback((v: string) => setReceivedIntoFilterUrl(v, "push"), [setReceivedIntoFilterUrl]);
  // Pinning a customer (via the search-suggestion dropdown below) swaps free-text
  // search for an exact customer_id filter -- that's what guarantees EVERY sale for
  // that customer shows, latest first, rather than only whatever still matches the
  // typed text (Zoho's "click a suggested invoice -> see this customer's history").
  // Only the id is URL-synced (the display name can't round-trip through a URL
  // param cheaply) -- the name is re-derived from whichever sale row the user
  // clicked, or re-resolved below if the page loads straight from a shared/
  // refreshed URL with only the id present.
  const [customerFilterId, setCustomerFilterIdUrl] = useUrlState("customer", "");
  const setCustomerFilterId = useCallback((v: string) => setCustomerFilterIdUrl(v, "push"), [setCustomerFilterIdUrl]);
  const [customerFilterName, setCustomerFilterName] = useState("");
  // Memoized -- a fresh {id,name} object literal every render (this is derived,
  // not its own useState) made buildFilterParams/fetchSales below see a "new"
  // customerFilter on every render once a customer was pinned, which broke
  // their useCallback memoization and caused fetchSales to re-run in an
  // infinite loop (the list staying permanently dimmed, unrelated to typing).
  const customerFilter = useMemo(
    () => (customerFilterId ? { id: customerFilterId, name: customerFilterName || "…" } : null),
    [customerFilterId, customerFilterName]
  );
  const setCustomerFilter = useCallback((v: { id: string; name: string } | null) => {
    setCustomerFilterId(v?.id || "");
    setCustomerFilterName(v?.name || "");
  }, [setCustomerFilterId]);
  // If the page loads with ?customer=<id> already in the URL (shared link,
  // refresh, or Back/Forward landing here) but no name cached locally yet,
  // resolve it once so the filter pill shows a real name instead of "…".
  useEffect(() => {
    if (!customerFilterId || customerFilterName) return;
    const supabase = createClient();
    supabase.from("customers").select("customer_name").eq("id", customerFilterId).single().then(({ data }: { data: { customer_name: string } | null }) => {
      if (data?.customer_name) setCustomerFilterName(data.customer_name);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerFilterId]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  // 'YYYY-MM', native <input type="month">.
  const [monthFilter, setMonthFilterUrl] = useUrlState("month", "");
  const setMonthFilter = useCallback((v: string) => setMonthFilterUrl(v, "push"), [setMonthFilterUrl]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchErr, setBatchErr] = useState("");
  const [awaitingInvoiceOnlyStr, setAwaitingInvoiceOnlyUrl] = useUrlState("awaiting_invoice", "");
  const awaitingInvoiceOnly = awaitingInvoiceOnlyStr === "1";
  const setAwaitingInvoiceOnly = useCallback(
    (v: boolean | ((prev: boolean) => boolean)) => {
      const next = typeof v === "function" ? v(awaitingInvoiceOnly) : v;
      setAwaitingInvoiceOnlyUrl(next ? "1" : "", "push");
    },
    [awaitingInvoiceOnly, setAwaitingInvoiceOnlyUrl]
  );
  // Voided sales are excluded from the ledger by default (matches every other
  // filter/stat here); toggling this shows ONLY voided ones, as an audit/reference
  // view -- mirrors the Vendors page's "Show deleted" pattern.
  const [showVoidedStr, setShowVoidedUrl] = useUrlState("voided", "");
  const showVoided = showVoidedStr === "1";
  const setShowVoided = useCallback((v: boolean) => setShowVoidedUrl(v ? "1" : "", "push"), [setShowVoidedUrl]);
  const [showBatchZoho, setShowBatchZoho] = useState(false);
  const [showBulkEwayBill, setShowBulkEwayBill] = useState(false);
  // Stat cards (Total Sold / Pending / Partial / Awaiting Invoice) need counts over
  // every matching sale, not just the current page -- SQL exact counts (see
  // /api/sales' counts=true branch), same pattern StockView.tsx uses for its own.
  const [statCounts, setStatCounts] = useState({ totalCount: 0, pendingCount: 0, partialCount: 0, awaitingInvoiceCount: 0, sumSaleTotal: 0, sumAmountPaid: 0 });
  // Which sale is open in the right-hand detail pane.
  const [activeSaleId, setActiveSaleId] = useState<string | null>(null);
  const isDesktop = useIsDesktopViewport();
  const { width: listPaneWidth, handleMouseDown: handlePaneResize } = useResizablePaneWidth("sales-list-pane-width");

  const buildFilterParams = useCallback((includeFinalized: boolean) => {
    const params = new URLSearchParams();
    // Nest filters: a pinned customer and free-text search (description/SKU/
    // amount/etc.) combine with AND, not either/or -- picking a customer then
    // typing narrows to that customer's sales matching the search.
    if (customerFilter) params.set("customer_id", customerFilter.id);
    if (search) params.set("search", search);
    if (paymentFilter) params.set("payment_status", paymentFilter);
    if (receivedIntoFilter) params.set("received_into", receivedIntoFilter);
    if (monthFilter) params.set("month", monthFilter);
    if (includeFinalized && awaitingInvoiceOnly) params.set("finalized", "false");
    return params;
  }, [search, customerFilter, paymentFilter, receivedIntoFilter, monthFilter, awaitingInvoiceOnly]);

  // Guards against an out-of-order response, same as StockView's fetchAssets: typing
  // "craving" with short pauses fires a request for "cra" and then "craving"; if the
  // "cra" answer lands last it must not overwrite the "craving" list (or its counts).
  const salesRequestIdRef = useRef(0);
  const statsRequestIdRef = useRef(0);
  const fetchSales = useCallback(async () => {
    const requestId = ++salesRequestIdRef.current;
    setLoading(true);
    const params = buildFilterParams(true);
    if (showVoided) params.set("voided", "true");
    params.set("page", String(page));
    params.set("limit", String(pageSize));
    // Newest sold first, matching every other ledger page's date-column default.
    params.set("sort", "sale_date");
    params.set("dir", "desc");
    const res = await apiFetch(`/api/sales?${params.toString()}`);
    const json = res.ok ? await res.json() : null;
    if (requestId !== salesRequestIdRef.current) return; // a newer search has superseded this one
    if (json) {
      const data: Sale[] = json.data || [];
      setSales(data);
      setTotal(json.total || 0);
      // Auto-open the first row on desktop (email/Zoho-Invoices convention) --
      // but only when nothing is selected yet, or the previously active sale
      // fell off this page/filter, so re-fetching after an edit doesn't yank
      // focus away from what the user is currently looking at.
      setActiveSaleId((prev) => (prev && data.some((s) => s.id === prev)) ? prev : (isDesktop ? (data[0]?.id ?? null) : null));
    } else {
      setSales([]);
      setTotal(0);
      setActiveSaleId(null);
    }
    setLoading(false);
  }, [buildFilterParams, showVoided, page, pageSize]);

  // SQL exact counts (see /api/sales' counts=true branch), deliberately excluding
  // the awaitingInvoiceOnly-driven `finalized` filter so Pending/Partial/Awaiting
  // Invoice always count across every matching sale independent of that toggle.
  const fetchStats = useCallback(async () => {
    const params = buildFilterParams(false);
    params.set("counts", "true");
    const requestId = ++statsRequestIdRef.current;
    const res = await apiFetch(`/api/sales?${params.toString()}`);
    const json = res.ok ? await res.json() : null;
    if (json && requestId === statsRequestIdRef.current) setStatCounts(json);
  }, [buildFilterParams]);

  // Any filter change invalidates the current page's meaning -- reset to page 1.
  // The reset itself writes the URL via `replace` (not `push`), so it never
  // becomes its own Back-undoable step -- Back on a filter change undoes the
  // filter AND its page reset together in one press, not two. This runs in an
  // effect (rather than during render, as before useUrlState) because it's now
  // a real navigation side effect (router.replace), not a bare setState -- but
  // since useUrlState's commit() updates local state synchronously before
  // calling router.replace, this still lands in the same React batch as
  // fetchSales' own effect below, so it does not reintroduce the double-fetch
  // the old inline-during-render comment was guarding against.
  const filterKey = JSON.stringify([search, customerFilter?.id, paymentFilter, receivedIntoFilter, monthFilter, awaitingInvoiceOnly, showVoided, pageSize]);
  const prevFilterKeyRef = useRef(filterKey);
  useEffect(() => {
    if (filterKey !== prevFilterKeyRef.current) {
      prevFilterKeyRef.current = filterKey;
      setPageUrl("1", "replace");
    }
  }, [filterKey, setPageUrl]);

  useEffect(() => { fetchSales(); }, [fetchSales]);
  useEffect(() => { fetchStats(); }, [fetchStats]);

  // Any row-level or batch mutation (edit, void, invoice, payment, customer
  // reassignment) needs both the visible page and the unpaginated stat counts
  // refreshed -- they're two separate fetches now that the table is paginated.
  const refresh = useCallback(() => { fetchSales(); fetchStats(); }, [fetchSales, fetchStats]);

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const { totalCount, pendingCount, partialCount, awaitingInvoiceCount, sumSaleTotal, sumAmountPaid } = statCounts;

  // Checkboxes are selectable on every row (any sale can be picked to total up for a
  // bank-reconciliation check) -- but combining into ONE invoice still only makes sense
  // for a set that's entirely un-finalized and non-voided, so that eligibility is
  // checked separately from "is this row selected at all" rather than baked into which
  // rows can be checked in the first place.
  const selectedSales = sales.filter(s => selected.has(s.id));
  const selectedTotal = selectedSales.reduce((a, s) => a + (Number(s.sale_total) || 0), 0);
  const selectedPaidTotal = selectedSales.reduce((a, s) => a + (Number(s.amount_paid) || 0), 0);
  const eligibleForCombinedInvoice = selectedSales.length >= 2 && selectedSales.every(s => !s.finalized && !s.is_deleted);

  // A combined invoice over the selected sales is either a Zoho recording (all
  // selected are external-mode) or ERP generation (none are) -- mixed selections
  // are already invalid (different entities) and the server rejects them.
  const allSelectedExternal = eligibleForCombinedInvoice && selectedSales.every(s => s.invoice_mode === "external");

  const { run: generateCombinedInvoice, pending: batchBusy } = useAsyncAction(async () => {
    setBatchErr("");
    const res = await apiFetch("/api/sales/finalize-batch", {
      method: "POST",
      body: JSON.stringify({ sale_ids: [...selected] }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBatchErr(data.error || "Failed to generate combined invoice.");
    } else {
      setSelected(new Set());
      refresh();
    }
  });

  const activeSale = useMemo(() => sales.find(s => s.id === activeSaleId) ?? null, [sales, activeSaleId]);

  return (
    <div className="p-4 flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
        <h1
          className="text-xl font-bold shrink-0"
          title="Every sale (units + accessories), payment tracking, and incentive attribution. Select 2+ un-invoiced sales for the same customer and account to combine them into one invoice."
        >
          Sales Ledger
        </h1>
        <a
          href="/dashboard/entry/sell?return_to=%2Fdashboard%2Fsales"
          className="bg-primary text-primary-foreground px-4 py-2 rounded text-sm font-medium shrink-0"
        >
          + New Sale
        </a>
      </div>

      <StatCardsRow
        cards={[
          { label: "Total Sold", value: totalCount },
          {
            label: "Payment Pending",
            value: pendingCount,
            active: paymentFilter === "pending",
            onClick: () => setPaymentFilter(paymentFilter === "pending" ? "" : "pending"),
          },
          {
            label: "Partial Payment",
            value: partialCount,
            active: paymentFilter === "partial",
            onClick: () => setPaymentFilter(paymentFilter === "partial" ? "" : "partial"),
          },
          {
            label: "Awaiting Invoice",
            value: awaitingInvoiceCount,
            active: awaitingInvoiceOnly,
            onClick: () => setAwaitingInvoiceOnly(prev => !prev),
          },
        ]}
      />

      <div className="flex gap-2 flex-wrap items-center mb-2">
        <div className="flex flex-col gap-1.5 flex-1 min-w-[180px]">
          {/* Nested filters: a pinned customer and the search box below it combine
              (AND) -- picking a customer narrows the list to their sales, then
              typing a price/description/SKU/etc. narrows further within that
              customer, instead of the pin replacing the search box entirely. */}
          {customerFilter && (
            <div className="h-8 flex items-center gap-1.5 px-3 border rounded-md bg-muted text-sm">
              <span className="truncate text-muted-foreground">Customer: <span className="font-medium text-foreground">{customerFilter.name}</span></span>
              <button type="button" onClick={() => setCustomerFilter(null)} className="text-muted-foreground hover:text-foreground ml-auto">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <div className="relative">
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onFocus={() => setShowSuggestions(true)}
              // Delay so a suggestion's onClick fires before the dropdown unmounts.
              onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
              placeholder={customerFilter ? "Narrow within this customer: price, description, SKU, invoice..." : "Search customer, asset, serial, invoice, amount..."}
              className="w-full"
            />
            {showSuggestions && !customerFilter && searchInput.trim() && (() => {
              const suggestions = sales.filter((s) => s.customer_id).slice(0, 8);
              return suggestions.length > 0 ? (
                <div className="absolute z-20 top-full left-0 mt-1 w-full max-w-md bg-card border rounded-md shadow-lg max-h-72 overflow-y-auto">
                  {suggestions.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setCustomerFilter({ id: s.customer_id!, name: s.customer_name || "Unknown customer" });
                        setSearchInput("");
                        setShowSuggestions(false);
                      }}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-muted border-b border-border last:border-0 flex items-baseline justify-between gap-2"
                    >
                      <span className="truncate">
                        <span className="font-medium">{s.customer_name || "—"}</span>
                        <span className="text-muted-foreground"> · {(s.original_sold_date || s.sale_date)?.slice(0, 10)}</span>
                      </span>
                      <span className="tabular-nums shrink-0">₹{s.sale_total?.toFixed(2)}</span>
                    </button>
                  ))}
                </div>
              ) : null;
            })()}
          </div>
        </div>
        <Select value={paymentFilter || "all"} onValueChange={(v) => setPaymentFilter(v === "all" ? "" : v)}>
          <SelectTrigger className="w-auto"><SelectValue placeholder="All Payment Statuses" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Payment Statuses</SelectItem>
            <SelectItem value="pending">Payment Pending</SelectItem>
            <SelectItem value="partial">Partial</SelectItem>
            <SelectItem value="paid">Paid</SelectItem>
          </SelectContent>
        </Select>
        <Select value={receivedIntoFilter || "all"} onValueChange={(v) => setReceivedIntoFilter(v === "all" ? "" : v)}>
          <SelectTrigger className="w-auto"><SelectValue placeholder="All Received Into" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Received Into</SelectItem>
            {PAYMENT_ACCOUNTS.map((acc) => (
              <SelectItem key={acc} value={acc}>{acc}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-1">
          <Input
            type="month"
            value={monthFilter}
            onChange={(e) => setMonthFilter(e.target.value)}
            className="h-8 w-auto"
            title="Filter by month"
          />
          {monthFilter && (
            <button type="button" onClick={() => setMonthFilter("")} title="Clear month filter" className="text-muted-foreground hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <Select value={String(pageSize)} onValueChange={(v) => setPageSize(Number(v))}>
          <SelectTrigger className="w-auto"><SelectValue /></SelectTrigger>
          <SelectContent>
            {PAGE_SIZE_OPTIONS.map((n) => (
              <SelectItem key={n} value={String(n)}>{n} / page</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="flex items-center gap-1.5 text-sm border p-2 rounded bg-card cursor-pointer">
          <Checkbox checked={showVoided} onCheckedChange={(v) => setShowVoided(!!v)} />
          Show voided
        </label>
        {isOwner && eligibleForCombinedInvoice && (
          allSelectedExternal ? (
            <button
              onClick={() => setShowBatchZoho(true)}
              className="bg-warning text-warning-foreground px-3 py-2 rounded text-sm"
            >
              Record Combined Zoho Invoice # ({selected.size})
            </button>
          ) : (
            <button
              onClick={() => generateCombinedInvoice()}
              disabled={batchBusy}
              className="bg-warning text-warning-foreground px-3 py-2 rounded text-sm disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {batchBusy && <Loader2 className="size-4 animate-spin" />}
              {batchBusy ? "Generating…" : `Generate Combined Invoice (${selected.size})`}
            </button>
          )
        )}
        {canEditSale && selected.size >= 2 && selectedSales.every(s => !s.is_deleted) && (
          <button
            onClick={() => setShowBulkEwayBill(true)}
            className="border px-3 py-2 rounded text-sm"
            title="Apply the same E-way Bill number/date to all selected sales -- e.g. several items that shipped under one invoice"
          >
            Update E-way Bill ({selected.size})
          </button>
        )}
        {batchErr && <span className="text-destructive text-xs">{batchErr}</span>}
      </div>
      {showBatchZoho && (
        <RecordZohoInvoiceDialog
          saleIds={[...selected]}
          onClose={() => setShowBatchZoho(false)}
          onRecorded={() => { setSelected(new Set()); refresh(); }}
        />
      )}
      {showBulkEwayBill && (
        <BulkEwayBillDialog
          saleIds={[...selected]}
          onClose={() => setShowBulkEwayBill(false)}
          onUpdated={() => { setSelected(new Set()); refresh(); }}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-xs text-muted-foreground">
        {/* Sum for whatever's currently searched/filtered (e.g. every line item on one
            invoice number) -- computed server-side (see /api/sales' counts=true branch),
            so it stays accurate across every matching sale, not just the current page,
            without fetching them all into the browser to add up. */}
        <span>
          {total} sale{total === 1 ? "" : "s"} in this view -- total <span className="font-medium text-foreground">₹{sumSaleTotal.toFixed(2)}</span>
          {" "}· paid <span className="font-medium text-foreground">₹{sumAmountPaid.toFixed(2)}</span>
        </span>
        {isOwner && selected.size > 0 && (
          <span>
            {selected.size} selected -- total <span className="font-medium text-foreground">₹{selectedTotal.toFixed(2)}</span>
            {" "}· paid <span className="font-medium text-foreground">₹{selectedPaidTotal.toFixed(2)}</span>
            {" "}
            <button type="button" onClick={() => setSelected(new Set())} className="underline hover:text-foreground">Clear</button>
          </span>
        )}
      </div>

      {loading && sales.length === 0 ? (
        <div>Loading...</div>
      ) : (
        <div className={cn(
          "flex-1 min-h-[1100px] md:min-h-[500px] lg:min-h-[320px] border rounded overflow-visible lg:overflow-hidden flex",
          // A background refresh (e.g. after Edit Sale saves) re-fetches in place
          // rather than unmounting this pane -- that's what keeps the list's scroll
          // position intact instead of snapping back to the top every time. This dim
          // is just a subtle "updating" signal, not a full loading-state swap.
          loading && "opacity-60"
        )}>
          {/* List pane -- hidden on mobile once a sale is open, matching an
              email client's drill-in navigation; always visible at md+. */}
          <div
            className={cn("w-full md:flex-shrink-0 border-r border-border flex flex-col", activeSale && "hidden md:flex")}
            style={isDesktop ? { width: listPaneWidth } : undefined}
          >
            <div className="flex-1 overflow-visible lg:overflow-y-auto">
              {sales.map((s) => (
                <SaleListItem
                  key={s.id}
                  sale={s}
                  active={s.id === activeSaleId}
                  selectable={isOwner}
                  checked={selected.has(s.id)}
                  onToggleCheck={() => toggleSelect(s.id)}
                  onOpen={() => setActiveSaleId(s.id)}
                />
              ))}
              {sales.length === 0 && (
                <p className="p-4 text-center text-sm text-muted-foreground">No sales found.</p>
              )}
            </div>
            <div className="border-t border-border p-2">
              <Pagination page={page} pageSize={pageSize} total={total} onPageChange={setPage} />
            </div>
          </div>

{isDesktop && (
  <div
    onMouseDown={handlePaneResize}
    className="hidden md:block w-1.5 shrink-0 cursor-col-resize hover:bg-primary/20 active:bg-primary/30"
    title="Drag to resize"
  />
)}

          {/* Detail pane -- full width on mobile (replaces the list), flex-1 at md+. */}
          <div className={cn("flex-1 min-w-0", !activeSale && "hidden md:flex md:items-center md:justify-center")}>
            {activeSale ? (
              <SaleDetailPane
                sale={activeSale}
                isOwner={isOwner}
                canEditSale={canEditSale}
                onDone={refresh}
                onBack={() => setActiveSaleId(null)}
              />
            ) : (
              <p className="text-sm text-muted-foreground">Select a sale to view details.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function SalesPageGuarded() {
  return (
    <RequirePageAccess pageKey="sales">
      <Suspense>
        <SalesLedgerPage />
      </Suspense>
    </RequirePageAccess>
  );
}
