"use client";

import { useState, useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Loader2, Pencil } from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { NON_SERIALIZED_CATEGORIES } from "@/lib/sku-categories";
import { useAsyncAction } from "@/lib/useAsyncAction";
import { useCustomOptions } from "@/lib/useCustomOptions";
import { SearchableSelect } from "@/components/SearchableSelect";
import { SearchableCustomerSelect } from "@/components/SearchableCustomerSelect";
import { ReasonConfirmDialog } from "@/components/ReasonConfirmDialog";
import { AddPaymentDialog } from "@/components/AddPaymentDialog";
import { AddInvoiceLineDialog } from "@/components/AddInvoiceLineDialog";
import { RecordZohoInvoiceDialog } from "@/components/RecordZohoInvoiceDialog";
import { FixSkuDialog } from "@/components/FixSkuDialog";
import { useRole } from "@/lib/auth/useRole";

const PAYMENT_ACCOUNTS = ["Digitalbluez", "Techtenth", "Cash"];
const ACCESSORY_CATEGORIES = NON_SERIALIZED_CATEGORIES.join(",");

interface BundledAccessory {
  accessory_id: string;
  quantity: number;
  accessory_name?: string;
  unit_price?: number;
}

interface SaleDetail {
  id: string;
  sale_date: string;
  customer_id: string | null;
  customer_name: string | null;
  asset_number: string | null;
  serial_number: string | null;
  accessory_id: string | null;
  asset_ledger_id: string | null;
  unit_sku_description: string | null;
  unit_full_sku_code: string | null;
  bundled_accessories: BundledAccessory[] | null;
  sale_base_price: number;
  sale_gst: number;
  sale_total: number;
  sale_type: string;
  payment_status: string;
  amount_paid: number;
  payment_account: string | null;
  sold_by: string | null;
  notes: string | null;
  finalized: boolean;
  invoice_number: string | null;
  invoice_id: string | null;
  invoice_mode?: "erp" | "external";
  payment_split?: { payment_account: string | null; amount: number }[] | null;
  eway_bill_number: string | null;
  eway_bill_date: string | null;
  is_deleted: boolean;
  history: { field_name: string; old_value: string | null; new_value: string | null; changed_at: string; reason: string | null }[];
}

interface SalePayment {
  id: string;
  amount: number;
  payment_account: string | null;
  note: string | null;
  recorded_at: string;
  recorded_by_name: string | null;
}

export function EditSaleDialog({
  saleId,
  onClose,
  onSaved,
}: {
  saleId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { isOwner } = useRole();
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  // Set when the server says this invoiced sale's customer change needs a
  // decision about the invoice (see PATCH /api/sales/[id], invoice_customer).
  const [invoicePrompt, setInvoicePrompt] = useState<{
    invoiceNumber: string; invoiceCustomer: string; canMove: boolean; blockedReason: string;
  } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidErr, setVoidErr] = useState("");

  const [customerId, setCustomerId] = useState<string | null>(null);
  const [soldBy, setSoldBy] = useState("");
  const [saleType, setSaleType] = useState("GST");
  const [saleDate, setSaleDate] = useState("");
  const [basePrice, setBasePrice] = useState(0);
  const [gstPercent, setGstPercent] = useState(18);
  // Stored sale_base_price is always pre-GST, so the field starts in 'pre_gst' mode --
  // switching to 'post_gst' just changes how the same number is interpreted/typed,
  // same convention as the New Entry -> Sell form's priceMode.
  const [priceMode, setPriceMode] = useState<"pre_gst" | "post_gst">("pre_gst");
  const [paymentAccount, setPaymentAccount] = useState("");
  const [notes, setNotes] = useState("");
  const [payments, setPayments] = useState<SalePayment[]>([]);
  const [showAddPayment, setShowAddPayment] = useState(false);
  const [showAddCharge, setShowAddCharge] = useState(false);
  const [showZohoDialog, setShowZohoDialog] = useState(false);
  const [editingEway, setEditingEway] = useState(false);
  const [ewayNumber, setEwayNumber] = useState("");
  const [ewayDate, setEwayDate] = useState("");
  const [ewayErr, setEwayErr] = useState("");

  const [bundled, setBundled] = useState<BundledAccessory[]>([]);
  const [bundleSearch, setBundleSearch] = useState("");
  const [bundleOptions, setBundleOptions] = useState<{ id: string; full_sku_code: string; sku_description: string; selling_price_default: number | null; quantity_in_stock: number | null }[]>([]);
  const [showChangeSku, setShowChangeSku] = useState(false);

  const { values: staffNames } = useCustomOptions("staff_names");

  useEffect(() => {
    if (!bundleSearch.trim()) { setBundleOptions([]); return; }
    const t = setTimeout(async () => {
      const res = await apiFetch(`/api/sku-master?category=${ACCESSORY_CATEGORIES}&search=${encodeURIComponent(bundleSearch)}`);
      setBundleOptions(res.ok ? await res.json() : []);
    }, 300);
    return () => clearTimeout(t);
  }, [bundleSearch]);

  const loadPayments = () => {
    apiFetch(`/api/sales/${saleId}/payments`).then(async (res) => {
      if (res.ok) setPayments(await res.json());
    });
  };

  useEffect(() => {
    apiFetch(`/api/sales/${saleId}`).then(async (res) => {
      if (res.ok) {
        const data: SaleDetail = await res.json();
        setSale(data);
        setCustomerId(data.customer_id);
        setSoldBy(data.sold_by || "");
        setSaleType(data.sale_type || "GST");
        setSaleDate(data.sale_date?.slice(0, 10) || "");
        // sale_base_price is the FULL pre-GST subtotal (laptop + any bundled accessory
        // add-ons), same as how the New Sale cart computes it (lineBaseGstPrice in
        // app/dashboard/entry/sell/page.tsx). basePrice below tracks the laptop-only
        // portion so the accessories list can be edited without the two going out of
        // sync -- subtract whatever accessory total was already baked in at load time.
        const initialAccessoriesTotal = (data.bundled_accessories || []).reduce(
          (sum, b) => sum + (b.unit_price || 0) * b.quantity, 0
        );
        setBasePrice(data.sale_base_price - initialAccessoriesTotal);
        setGstPercent(data.sale_base_price ? Math.round((data.sale_gst / data.sale_base_price) * 10000) / 100 : 18);
        setPaymentAccount(data.payment_account || "");
        setNotes(data.notes || "");
        setBundled(data.bundled_accessories || []);
      } else {
        setErr("Failed to load sale.");
      }
      setLoading(false);
    });
    loadPayments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saleId]);

  // Switching modes converts the typed number so the customer-facing total stays the
  // same -- never just relabels a stale number under the new meaning (mirrors
  // handlePriceModeChange in app/dashboard/entry/sell/page.tsx).
  const handlePriceModeChange = (newMode: "pre_gst" | "post_gst") => {
    if (saleType === "GST" && newMode !== priceMode && basePrice) {
      const converted = newMode === "post_gst"
        ? Math.round(basePrice * (1 + gstPercent / 100) * 100) / 100
        : Math.round((basePrice / (1 + gstPercent / 100)) * 100) / 100;
      setBasePrice(converted);
    }
    setPriceMode(newMode);
  };

  // Bundled accessories are always treated as already pre-GST and added on top of the
  // laptop's own price, same convention as the New Sale cart (bundledAddOnsTotal in
  // app/dashboard/entry/sell/page.tsx) -- so editing an accessory's price/quantity here
  // flows straight into the total instead of being a disconnected, purely-informational
  // number the editor has to manually reconcile into Base Price themselves.
  const accessoriesSubtotal = sale?.asset_ledger_id
    ? bundled.reduce((sum, b) => sum + (b.unit_price || 0) * b.quantity, 0)
    : 0;

  // Pre-GST subtotal, GST amount, and total recomputed live from the current form
  // fields -- distinct from the stale sale.sale_total snapshot shown in the Payment
  // section, which only reflects what was last saved.
  const laptopPreGst = saleType === "GST" && priceMode === "post_gst" && basePrice
    ? Math.round((basePrice / (1 + gstPercent / 100)) * 100) / 100
    : basePrice;
  const interimSubtotal = laptopPreGst + accessoriesSubtotal;
  const interimGst = saleType === "GST" ? Math.round(interimSubtotal * gstPercent * 100) / 10000 : 0;
  const interimTotal = interimSubtotal + interimGst;

  const deletePayment = async (paymentId: string) => {
    if (!confirm("Remove this payment entry? This cannot be undone.")) return;
    const res = await apiFetch(`/api/sales/${saleId}/payments/${paymentId}`, { method: "DELETE" });
    if (res.ok) {
      loadPayments();
      apiFetch(`/api/sales/${saleId}`).then(async (r) => { if (r.ok) setSale(await r.json()); });
    } else {
      const e = await res.json().catch(() => ({}));
      alert(e.error || "Failed to remove payment.");
    }
  };

  const editPaymentDate = async (paymentId: string, newDate: string) => {
    const res = await apiFetch(`/api/sales/${saleId}/payments/${paymentId}`, {
      method: "PATCH",
      body: JSON.stringify({ recorded_at: newDate }),
    });
    if (res.ok) {
      loadPayments();
    } else {
      const e = await res.json().catch(() => ({}));
      alert(e.error || "Failed to update payment date.");
    }
  };

  const { run: save, pending: saving } = useAsyncAction(async (invoiceChoice?: "move" | "keep") => {
    setErr("");
    setInvoicePrompt(null);
    try {
      const body: Record<string, unknown> = {
        customer_id: customerId,
        // The answer to the invoiced-customer prompt also acknowledges the
        // invoiced-price warning, so the owner sees one question, not two.
        ...(invoiceChoice ? { invoice_customer: invoiceChoice, confirm_despite_invoice: true } : {}),
        sold_by: soldBy,
        sale_type: saleType,
        sale_date: saleDate,
        sale_base_price: interimSubtotal,
        gst_percentage: saleType === "GST" ? gstPercent : 0,
        payment_account: paymentAccount || null,
        notes: notes || null,
        ...(sale?.asset_ledger_id
          ? { bundled_accessories: bundled.map(({ accessory_id, quantity, unit_price }) => ({ accessory_id, quantity, unit_price: unit_price || 0 })) }
          : {}),
      };
      let res = await apiFetch(`/api/sales/${saleId}`, { method: "PATCH", body: JSON.stringify(body) });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        if (e.error_code === "invoiced_customer_change") {
          setInvoicePrompt({
            invoiceNumber: e.invoice_number || "",
            invoiceCustomer: e.invoice_customer_name || "",
            canMove: !!e.can_move_invoice,
            blockedReason: e.move_blocked_reason || "",
          });
          return;
        }
        if (e.error_code === "already_invoiced") {
          if (!confirm(`${e.error}\n\nProceed anyway?`)) return;
          res = await apiFetch(`/api/sales/${saleId}`, { method: "PATCH", body: JSON.stringify({ ...body, confirm_despite_invoice: true }) });
        }
        if (!res.ok) {
          const e2 = await res.json().catch(() => ({}));
          setErr(e2.error || "Failed to save.");
          return;
        }
      }
      const saved = await res.json().catch(() => ({}));
      if (saved.invoice_move_error) alert(`The sale was saved, but the invoice still has the old customer:\n${saved.invoice_move_error}`);
      onSaved();
      onClose();
    } catch (e: any) {
      // A thrown error (network failure, JSON parse issue) would otherwise be
      // silently swallowed by useAsyncAction's run() -- it has no catch block by
      // design (only try/finally, so a double-click can't fire a second request
      // while one is in flight), so this dialog must catch and surface its own
      // errors rather than relying on that wrapper to do it.
      setErr(e?.message || "Failed to save.");
    }
  });

  const handleVoid = async (reason: string) => {
    setVoidErr("");
    let res = await apiFetch(`/api/sales/${saleId}/void`, { method: "POST", body: JSON.stringify({ reason }) });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      if (e.error_code === "already_invoiced") {
        if (!confirm(`${e.error}\n\nProceed anyway?`)) return;
        res = await apiFetch(`/api/sales/${saleId}/void`, { method: "POST", body: JSON.stringify({ reason, confirm_despite_invoice: true }) });
      }
      if (!res.ok) {
        const e2 = await res.json().catch(() => ({}));
        setVoidErr(e2.error || "Failed to void sale.");
        throw new Error(e2.error || "Failed to void sale.");
      }
    }
    setVoidOpen(false);
    onSaved();
    onClose();
  };

  const { run: saveEway, pending: savingEway } = useAsyncAction(async () => {
    setEwayErr("");
    const res = await apiFetch(`/api/sales/${saleId}`, {
      method: "PATCH",
      body: JSON.stringify({ eway_bill_number: ewayNumber.trim() || null, eway_bill_date: ewayDate || null }),
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      setEwayErr(e.error || "Failed to save.");
      throw new Error(e.error || "Failed to save.");
    }
    setEditingEway(false);
    apiFetch(`/api/sales/${saleId}`).then(async (r) => { if (r.ok) setSale(await r.json()); });
    onSaved();
  });

  return (
    // Hidden (not closed) while the Zoho pop-up is up: it is a plain overlay, and
    // under an open Radix dialog it sits behind the backdrop and gets no clicks.
    <Dialog open={!showZohoDialog} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Sale</DialogTitle>
          <DialogDescription>
            {sale?.asset_number || (sale?.serial_number ? `SN: ${sale.serial_number}` : "Accessory sale")}
            {(sale?.unit_sku_description || sale?.unit_full_sku_code) && (
              <span className="block text-foreground">
                {sale.unit_sku_description || sale.unit_full_sku_code}
                {sale.unit_sku_description && sale.unit_full_sku_code && <span className="text-muted-foreground"> · {sale.unit_full_sku_code}</span>}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="py-6 text-center text-sm text-muted-foreground">Loading…</div>
        ) : !sale ? (
          <div className="py-6 text-center text-sm text-destructive">{err || "Sale not found."}</div>
        ) : (
          <div className="space-y-4">
            {err && <div className="text-destructive text-sm">{err}</div>}
            {sale.is_deleted && (
              <div className="bg-destructive/10 border border-destructive/20 text-destructive text-sm rounded p-2">
                This sale was voided and is read-only -- kept here for reference only. See correction history below for the reason.
              </div>
            )}

            <div>
              <Label>Customer</Label>
              <SearchableCustomerSelect value={customerId} onChange={setCustomerId} onCustomerData={() => {}} />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Sold By</Label>
                <SearchableSelect options={staffNames} value={soldBy} onChange={setSoldBy} placeholder="Select..." />
              </div>
              <div>
                <Label>Sale Date</Label>
                <Input type="date" value={saleDate} onChange={(e) => setSaleDate(e.target.value)} />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Sale Type</Label>
                <Select value={saleType} onValueChange={setSaleType}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="GST">GST</SelectItem>
                    <SelectItem value="Cash">Cash</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>
                  {sale.asset_ledger_id ? "Laptop Price" : saleType === "GST" && priceMode === "post_gst" ? "Price" : "Base Price"}
                  {saleType === "GST" && priceMode === "post_gst" ? " (GST-Incl., ₹)" : " (₹)"}
                </Label>
                <Input type="number" value={basePrice} onChange={(e) => setBasePrice(Number(e.target.value))} className="text-right" />
              </div>
            </div>

            {saleType === "GST" && (
              <>
                <div>
                  <Label>GST %</Label>
                  <Input type="number" value={gstPercent} onChange={(e) => setGstPercent(Number(e.target.value))} className="w-32 text-right" />
                </div>

                <div>
                  <Label>Price entered above is</Label>
                  <div className="flex gap-4 text-sm mt-1">
                    <label className="flex items-center gap-1.5">
                      <input type="radio" checked={priceMode === "pre_gst"} onChange={() => handlePriceModeChange("pre_gst")} />
                      Before GST
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input type="radio" checked={priceMode === "post_gst"} onChange={() => handlePriceModeChange("post_gst")} />
                      After GST (Inclusive)
                    </label>
                  </div>
                </div>
              </>
            )}

            <div className="border rounded p-3 text-right text-sm space-y-1 bg-muted">
              {accessoriesSubtotal > 0 && (
                <>
                  <p className="text-muted-foreground">Laptop: ₹{laptopPreGst.toFixed(2)} + Accessories: ₹{accessoriesSubtotal.toFixed(2)}</p>
                </>
              )}
              {saleType === "GST" && (priceMode === "post_gst" || accessoriesSubtotal > 0) && <p>Pre-GST: ₹{interimSubtotal.toFixed(2)}</p>}
              {saleType === "GST" && <p>GST: ₹{interimGst.toFixed(2)}</p>}
              <p className="font-bold text-base">Total: ₹{interimTotal.toFixed(2)}</p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Received Into (default)</Label>
                <Select value={paymentAccount} onValueChange={setPaymentAccount}>
                  <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                  <SelectContent>
                    {PAYMENT_ACCOUNTS.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div>
              <Label>Notes</Label>
              <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>

            {sale.asset_ledger_id && (
              <div className="border rounded p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <Label>Laptop / SKU</Label>
                    <p className="text-sm text-muted-foreground truncate">
                      {sale.unit_sku_description || sale.unit_full_sku_code || "—"}
                    </p>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => setShowChangeSku(true)}>Change SKU</Button>
                </div>
                <Label>Bundled Accessories</Label>
                <input
                  value={bundleSearch}
                  onChange={(e) => setBundleSearch(e.target.value)}
                  placeholder="Search accessory to add..."
                  className="border p-2 w-full rounded text-sm"
                />
                {bundleOptions.length > 0 && (
                  <ul className="border rounded divide-y max-h-32 overflow-y-auto text-sm">
                    {bundleOptions.map((a) => {
                      const outOfStock = (a.quantity_in_stock ?? 0) <= 0;
                      return (
                        <li
                          key={a.id}
                          className={`p-2 flex items-center justify-between gap-2 ${outOfStock ? "opacity-50 cursor-not-allowed" : "hover:bg-muted cursor-pointer"}`}
                          onClick={() => {
                            if (outOfStock) return;
                            if (bundled.some((b) => b.accessory_id === a.id)) return;
                            setBundled((prev) => [...prev, { accessory_id: a.id, quantity: 1, accessory_name: a.sku_description, unit_price: a.selling_price_default || 0 }]);
                            setBundleSearch("");
                            setBundleOptions([]);
                          }}
                        >
                          <span className="min-w-0 truncate">{a.full_sku_code} — {a.sku_description}</span>
                          <span className={`shrink-0 text-xs ${outOfStock ? "text-destructive" : "text-muted-foreground"}`}>
                            {outOfStock ? "Out of stock" : `${a.quantity_in_stock} in stock`}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {bundled.length > 0 && (
                  <ul className="text-sm divide-y border rounded">
                    {bundled.map((b, idx) => (
                      <li key={b.accessory_id} className="p-2 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate">{b.accessory_name || b.accessory_id}</span>
                          <Button type="button" size="sm" variant="link" className="text-destructive shrink-0" onClick={() => setBundled((prev) => prev.filter((_, i) => i !== idx))}>
                            Remove
                          </Button>
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap text-xs text-muted-foreground">
                          <Label className="text-xs text-muted-foreground">Qty</Label>
                          <Input
                            type="number"
                            min={1}
                            value={b.quantity}
                            className="w-14 text-right"
                            onChange={(e) =>
                              setBundled((prev) => prev.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) || 1 } : x)))
                            }
                          />
                          <Label className="text-xs text-muted-foreground">₹</Label>
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            value={b.unit_price ?? 0}
                            className="w-20 text-right"
                            onChange={(e) =>
                              setBundled((prev) => prev.map((x, i) => (i === idx ? { ...x, unit_price: Number(e.target.value) || 0 } : x)))
                            }
                          />
                        </div>
                      </li>
                    ))}
                    <li className="p-2 flex items-center justify-between gap-2 font-medium bg-muted/40">
                      <span>Accessories subtotal</span>
                      <span className="tabular-nums">
                        ₹{bundled.reduce((sum, b) => sum + (b.unit_price || 0) * b.quantity, 0).toFixed(2)}
                      </span>
                    </li>
                  </ul>
                )}
                <p className="text-xs text-muted-foreground">
                  Accessory prices are added on top of Laptop Price automatically -- see the breakdown below the price fields.
                </p>
              </div>
            )}

            {showChangeSku && sale.asset_ledger_id && (
              <FixSkuDialog
                assetId={sale.asset_ledger_id}
                onClose={() => setShowChangeSku(false)}
                onReassigned={() => { setShowChangeSku(false); onSaved(); }}
              />
            )}

            <div className="border rounded p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <Label>Payment</Label>
                  <div className="text-sm capitalize">
                    {sale.payment_status} · ₹{sale.amount_paid?.toFixed(2)} of ₹{sale.sale_total?.toFixed(2)}
                  </div>
                  {sale.payment_split && (
                    <div className="text-xs text-warning mt-0.5">
                      Split: {sale.payment_split.map((p) => `${p.payment_account || "Unspecified"} ₹${p.amount.toFixed(2)}`).join(" · ")}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {/* Jump straight to adding a line (e.g. a shipping charge)
                      onto this sale's already-generated invoice, without
                      leaving the Edit Sale dialog to find it -- see
                      POST /api/invoices/[id]/items. Owner-only, matching
                      that route's gate. */}
                  {isOwner && sale.finalized && sale.invoice_id && (
                    <Button type="button" size="sm" variant="outline" onClick={() => setShowAddCharge(true)}>
                      Add Charge to Invoice
                    </Button>
                  )}
                  {/* Same transition-period shortcut as Sales Ledger's own detail
                      pane -- records the invoice number Zoho already issued for
                      this sale rather than generating a new one in the ERP. Only
                      offered while the sale isn't yet invoiced and its entity is
                      still on external (Zoho) invoicing. */}
                  {isOwner && !sale.finalized && sale.invoice_mode === "external" && (
                    <Button type="button" size="sm" variant="outline" onClick={() => setShowZohoDialog(true)}>
                      Record Zoho Invoice #
                    </Button>
                  )}
                  {sale.payment_status !== "paid" && (
                    <Button type="button" size="sm" variant="outline" onClick={() => setShowAddPayment(true)}>
                      Add Payment
                    </Button>
                  )}
                </div>
              </div>
              {payments.length > 0 && (
                <ul className="text-xs border-t pt-2 divide-y max-h-32 overflow-y-auto">
                  {payments.map((p) => (
                    <li key={p.id} className="py-1 flex items-center justify-between gap-2">
                      <div>
                        ₹{p.amount.toFixed(2)}{p.payment_account ? ` · ${p.payment_account}` : ""}
                        {p.note ? ` · ${p.note}` : ""}
                        <div className="text-muted-foreground flex items-center gap-1">
                          {isOwner ? (
                            <input
                              type="date"
                              defaultValue={p.recorded_at?.slice(0, 10)}
                              max={new Date().toISOString().slice(0, 10)}
                              onBlur={(e) => {
                                const next = e.target.value;
                                if (next && next !== p.recorded_at?.slice(0, 10)) editPaymentDate(p.id, next);
                              }}
                              className="border rounded px-1 py-0.5 text-xs bg-transparent"
                              title="Payment date -- editable"
                            />
                          ) : (
                            new Date(p.recorded_at).toLocaleDateString()
                          )}
                          {p.recorded_by_name ? ` · ${p.recorded_by_name}` : ""}
                        </div>
                      </div>
                      {isOwner && (
                        <button type="button" onClick={() => deletePayment(p.id)} className="text-destructive underline shrink-0">
                          Remove
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Not every sale needs an e-way bill (only GST goods movement above
                the threshold) -- a quiet, optional field filled in after the
                fact once the bill is raised, same field/gating as Sales
                Ledger's own EwayBillField. */}
            <div className="border rounded p-3">
              <Label>E-way Bill</Label>
              {editingEway ? (
                <div className="flex flex-wrap items-center gap-1.5 mt-1">
                  <Input value={ewayNumber} onChange={(e) => setEwayNumber(e.target.value)} placeholder="E-way bill number" className="h-8 w-40" />
                  <Input type="date" value={ewayDate} onChange={(e) => setEwayDate(e.target.value)} className="h-8 w-36" />
                  <Button size="sm" onClick={() => saveEway()} disabled={savingEway} loading={savingEway}>Save</Button>
                  <Button size="sm" variant="outline" onClick={() => setEditingEway(false)} disabled={savingEway}>Cancel</Button>
                  {ewayErr && <span className="text-destructive text-xs">{ewayErr}</span>}
                </div>
              ) : (
                <div className="text-sm mt-1 inline-flex items-center gap-1.5">
                  {sale.eway_bill_number || sale.eway_bill_date ? (
                    <>
                      {sale.eway_bill_number || "—"}
                      {sale.eway_bill_date && ` · dated ${sale.eway_bill_date.slice(0, 10)}`}
                    </>
                  ) : (
                    <span className="text-muted-foreground">Not set</span>
                  )}
                  {isOwner && (
                    <button
                      type="button"
                      title="Edit e-way bill"
                      onClick={() => { setEwayNumber(sale.eway_bill_number || ""); setEwayDate(sale.eway_bill_date || ""); setEwayErr(""); setEditingEway(true); }}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {sale.history.length > 0 && (
              <div>
                <button type="button" onClick={() => setShowHistory((v) => !v)} className="text-xs text-primary underline">
                  {showHistory ? "Hide" : "Show"} correction history ({sale.history.length})
                </button>
                {showHistory && (
                  <ul className="mt-2 text-xs border rounded divide-y max-h-40 overflow-y-auto">
                    {sale.history.map((h, i) => (
                      <li key={i} className="p-2">
                        <span className="font-medium">{h.field_name}</span>: {h.old_value ?? "—"} → {h.new_value ?? "—"}
                        {h.reason && <div className="text-muted-foreground">Reason: {h.reason}</div>}
                        <div className="text-muted-foreground">{new Date(h.changed_at).toLocaleString()}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {isOwner && !sale.is_deleted && (
              <div className="border-t pt-3">
                <Button variant="destructive" size="sm" onClick={() => setVoidOpen(true)}>
                  Void this sale
                </Button>
                <p className="text-xs text-muted-foreground mt-1">
                  Reverses stock and marks this sale voided. Does not touch an already-generated invoice.
                </p>
              </div>
            )}
          </div>
        )}

        {invoicePrompt && (
          <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            <p>
              This sale is on invoice <span className="font-mono">{invoicePrompt.invoiceNumber}</span>, billed to{" "}
              <strong>{invoicePrompt.invoiceCustomer || "the old customer"}</strong>. The invoice keeps its own copy of the
              customer, so it won&apos;t change unless you move it too.
            </p>
            {!invoicePrompt.canMove && invoicePrompt.blockedReason && (
              <p className="text-muted-foreground">The invoice can&apos;t be moved now: {invoicePrompt.blockedReason}</p>
            )}
            <div className="flex flex-wrap gap-2">
              {invoicePrompt.canMove && (
                <Button size="sm" onClick={() => save("move")} disabled={saving}>Save and move the invoice too</Button>
              )}
              <Button size="sm" variant="outline" onClick={() => save("keep")} disabled={saving}>
                Save the sale only
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setInvoicePrompt(null)} disabled={saving}>Back</Button>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>{sale?.is_deleted ? "Close" : "Cancel"}</Button>
          {!sale?.is_deleted && (
            <Button onClick={() => save()} disabled={saving || loading || !sale} loading={saving}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              Save
            </Button>
          )}
        </DialogFooter>
      </DialogContent>

      {voidOpen && (
        <ReasonConfirmDialog
          open={voidOpen}
          onOpenChange={setVoidOpen}
          title="Void this sale?"
          description="This reverses stock (unit returns to sellable, accessory quantity restored) and marks the sale voided. It does not touch an already-generated invoice."
          confirmLabel="Void Sale"
          error={voidErr}
          onConfirm={handleVoid}
        />
      )}

      {showAddPayment && sale && (
        <AddPaymentDialog
          saleId={saleId}
          balanceDue={sale.sale_total - sale.amount_paid}
          customerId={sale.customer_id}
          onClose={() => setShowAddPayment(false)}
          onSaved={() => {
            loadPayments();
            apiFetch(`/api/sales/${saleId}`).then(async (r) => { if (r.ok) setSale(await r.json()); });
            onSaved();
          }}
        />
      )}

      {showAddCharge && sale?.invoice_id && (
        <AddInvoiceLineDialog
          invoiceId={sale.invoice_id}
          defaultGstRate={sale.sale_type === "GST" ? 18 : 0}
          onClose={() => setShowAddCharge(false)}
          onAdded={onSaved}
        />
      )}

      {showZohoDialog && (
        <RecordZohoInvoiceDialog
          saleIds={[saleId]}
          onClose={() => setShowZohoDialog(false)}
          onRecorded={() => {
            apiFetch(`/api/sales/${saleId}`).then(async (r) => { if (r.ok) setSale(await r.json()); });
            onSaved();
          }}
        />
      )}
    </Dialog>
  );
}
