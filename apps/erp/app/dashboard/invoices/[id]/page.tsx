"use client";

import { useState, useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ArrowLeft, Edit, Printer, FileText, Mail, Eye, Building2, User, Landmark, X, Truck, Pencil, Copy, MessageCircle } from "lucide-react";
import { format } from "date-fns";
import { apiFetch } from "@/lib/api-client";
import RequirePageAccess from "@/components/RequirePageAccess";
import { useAsyncAction } from "@/lib/useAsyncAction";
import PdfPreviewDialog from "@/components/PdfPreviewDialog";
import { downloadPdfFromResponse, previewablePdfUrl } from "@/lib/download-pdf";
import { StatusBadge } from "@/components/StatusBadge";
import { INVOICE_STATUS_TONES, toneFor } from "@/lib/status-styles";
import { useRole } from "@/lib/auth/useRole";
import { ReasonConfirmDialog } from "@/components/ReasonConfirmDialog";
import { AddInvoiceLineDialog } from "@/components/AddInvoiceLineDialog";
import { SimpleModal } from "@/components/SimpleModal";
import { CornerRibbon } from "@/components/CornerRibbon";
import type { Tone } from "@/lib/status-styles";
import { STATE_CODE_TO_NAME } from "@db/shared";

function money(n: number | null | undefined) {
  return `₹${Number(n || 0).toFixed(2)}`;
}

// Only the statuses worth a banner-level "glance across the room" callout --
// the rest (draft/sent/pending_approval/approved) already read fine from the
// StatusBadge pill in the header band just below.
const INVOICE_RIBBONS: Record<string, { label: string; tone: Tone }> = {
  paid: { label: "Paid", tone: "success" },
  overdue: { label: "Overdue", tone: "danger" },
  void: { label: "Void", tone: "neutral" },
};

// `invoiceId`/`embedded` let this exact component be reused inline inside the
// Invoices list page's detail pane instead of duplicating this rendering logic
// a second time -- embedded mode fetches by the given id instead of a route
// param, and drops the standalone-page chrome (Back button, outer max-width),
// which the list page's pane already supplies.
export function ViewInvoicePage({ invoiceId, embedded }: { invoiceId?: string; embedded?: boolean } = {}) {
  const params = useParams();
  const id = invoiceId ?? (params.id as string);
  const [invoice, setInvoice] = useState<any>(null);
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const router = useRouter();
  const supabase = createClient();
  const { isOwner } = useRole();
  const [removingItem, setRemovingItem] = useState<any>(null);
  const [addingLine, setAddingLine] = useState(false);
  const [removeErr, setRemoveErr] = useState("");
  const [editingEway, setEditingEway] = useState(false);
  const [ewayNumber, setEwayNumber] = useState("");
  const [ewayDate, setEwayDate] = useState("");
  const [ewayErr, setEwayErr] = useState("");
  const [creditingNote, setCreditingNote] = useState(false);
  const [creditReason, setCreditReason] = useState("");
  const [creditErr, setCreditErr] = useState("");
  const [creditBusy, setCreditBusy] = useState(false);

  // Issuing a credit note is the correct way to undo an invoiced sale -- voiding
  // the sale alone leaves the invoice standing, which is why the void route
  // warns that the two will then disagree.
  const issueCreditNote = async () => {
    if (!creditReason.trim()) { setCreditErr("A reason is required."); return; }
    setCreditBusy(true); setCreditErr("");
    try {
      const res = await apiFetch("/api/credit-notes", {
        method: "POST",
        body: JSON.stringify({ invoice_id: id, reason: creditReason.trim() }),
      });
      const data = await res.json();
      if (!res.ok) { setCreditErr(data?.error || "Could not issue the credit note."); return; }
      setCreditingNote(false); setCreditReason("");
      router.push(`/dashboard/invoices/${data.credit_note.id}`);
    } finally { setCreditBusy(false); }
  };

  const fetchInvoice = async () => {
    const { data: invoiceData, error: invoiceError } = await supabase
      .from("invoices")
      .select("*")
      .eq("id", id)
      .single();

    if (invoiceError) {
      console.error(invoiceError);
      router.push("/dashboard/invoices");
      return;
    }

    const { data: itemsData, error: itemsError } = await supabase
      .from("invoice_items")
      .select("*")
      .eq("invoice_id", id)
      // Arranged order from the invoice form; lines added later (Add Charge, splits,
      // sale-generated invoices) have none and follow in the order they were added.
      .order("sort_order", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: true });

    if (!itemsError) setItems(itemsData || []);

    setInvoice(invoiceData);
    setLoading(false);
  };

  useEffect(() => {
    if (id) fetchInvoice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const { run: handleSaveEway, pending: savingEway } = useAsyncAction(async () => {
    setEwayErr("");
    const { error } = await supabase
      .from("invoices")
      .update({
        eway_bill_number: ewayNumber.trim() || null,
        eway_bill_date: ewayDate || null,
      })
      .eq("id", id);
    if (error) {
      setEwayErr(error.message || "Failed to save e-way bill.");
      throw new Error(error.message || "Failed to save e-way bill.");
    }
    setInvoice((prev: any) => ({ ...prev, eway_bill_number: ewayNumber.trim() || null, eway_bill_date: ewayDate || null }));
    setEditingEway(false);
  });

  // Place of supply decides CGST+SGST vs IGST. Editable on an issued invoice (owner,
  // unfiled month) because only the tax head moves -- totals stay the same.
  const [editingPos, setEditingPos] = useState(false);
  const [posValue, setPosValue] = useState("");
  const [posErr, setPosErr] = useState("");
  const { run: handleSavePos, pending: savingPos } = useAsyncAction(async () => {
    setPosErr("");
    const res = await apiFetch(`/api/invoices/${id}/place-of-supply`, {
      method: "PATCH",
      body: JSON.stringify({ place_of_supply: posValue }),
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      setPosErr(e.error || "Failed to change place of supply.");
      return;
    }
    setEditingPos(false);
    await fetchInvoice();
  });

  // One line's HSN/SAC, via the audited, filed-month-guarded route GST step 6 uses.
  // Only this invoice line changes -- not the SKU.
  const [hsnEdit, setHsnEdit] = useState<{ id: string; code: string } | null>(null);
  const [hsnErr, setHsnErr] = useState("");
  const { run: handleSaveHsn, pending: savingHsn } = useAsyncAction(async () => {
    if (!hsnEdit) return;
    setHsnErr("");
    const res = await apiFetch(`/api/invoice-items/${hsnEdit.id}/hsn`, {
      method: "PATCH",
      body: JSON.stringify({ hsn_code: hsnEdit.code }),
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      setHsnErr(e.error || "Failed to change HSN.");
      return;
    }
    setHsnEdit(null);
    await fetchInvoice();
  });

  const handleRemoveItem = async (reason: string) => {
    setRemoveErr("");
    const res = await apiFetch(`/api/invoices/${id}/items/${removingItem.sale_id}`, {
      method: "DELETE",
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      setRemoveErr(e.error || "Failed to remove item.");
      throw new Error(e.error || "Failed to remove item.");
    }
    setRemovingItem(null);
    await fetchInvoice();
  };

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const { run: handleDownloadPDF, pending: downloading } = useAsyncAction(async () => {
    if (!invoice) return;
    const res = await apiFetch(`/api/invoices/${invoice.id}/pdf`);
    if (!res.ok) {
      console.error("Failed to generate PDF", await res.text());
      return;
    }
    await downloadPdfFromResponse(res, `Invoice_${invoice.invoice_number}.pdf`);
  });

  const { run: handlePreviewPDF, pending: previewing } = useAsyncAction(async () => {
    if (!invoice) return;
    const res = await apiFetch(`/api/invoices/${invoice.id}/pdf`);
    if (!res.ok) {
      console.error("Failed to generate PDF", await res.text());
      return;
    }
    setPreviewUrl(await previewablePdfUrl(res, `Invoice_${invoice.invoice_number}.pdf`));
  });

  const { run: handleEmail, pending: emailing } = useAsyncAction(async () => {
    if (!invoice) return;
    const to = window.prompt("Send invoice to which email address?", invoice.customer_email || "");
    if (!to) return;
    const res = await apiFetch(`/api/invoices/${invoice.id}/email`, {
      method: "POST",
      body: JSON.stringify({ to }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.error || "Failed to send email.");
    } else {
      alert(`Sent to ${data.sent_to}.`);
    }
  });

  // WhatsApp: the server makes the PDF + a short digitalbluez.com/d/<code> link and
  // hands back wa.me links that pre-fill the message (same as Quotations/PI).
  // Nothing is sent until someone presses send in WhatsApp.
  const [share, setShare] = useState<{ whatsapp_to_customer: string | null; whatsapp_pick_chat: string; pdf_url: string; customer_phone: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const { run: shareWhatsApp, pending: sharing } = useAsyncAction(async () => {
    setCopied(false);
    const res = await apiFetch(`/api/invoices/${id}/share`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { alert(data.error || "Could not create the WhatsApp link."); return; }
    setShare(data);
  });

  if (loading) return <div className="p-6 text-muted-foreground">Loading...</div>;
  if (!invoice) return <div className="p-6 text-muted-foreground">Invoice not found</div>;

  const isGst = items.some((i) => i.gst_type);
  // Per-line split from the stored row. `amount` is the GST-inclusive line total
  // that Grand Total is built from, so Base is derived as amount - tax rather than
  // qty x rate: some Zoho-imported lines store `rate` as the whole line's pre-GST
  // value (e.g. qty 2, rate 420, amount 495.60), so qty x rate would overstate them.
  const lineTax = (i: any) => Number(i.cgst_amount || 0) + Number(i.sgst_amount || 0) + Number(i.igst_amount || 0);
  const lineBase = (i: any) => Number(i.amount || 0) - lineTax(i);
  const sumOf = (field: string) => items.reduce((a, i) => a + Number(i[field] || 0), 0);
  const isIntra = items.some((i) => i.gst_type === "CGST_SGST");
  const hasIgst = items.some((i) => i.gst_type === "IGST");

  return (
    <div className={embedded ? "space-y-6" : "max-w-5xl mx-auto space-y-6"}>
      {/* ---------- Toolbar ---------- */}
      <div className="flex flex-wrap justify-between items-center gap-2">
        {embedded ? <span /> : (
          <Button variant="ghost" onClick={() => router.back()}>
            <ArrowLeft className="mr-2 h-4 w-4" /> Back
          </Button>
        )}
        <div className="flex flex-wrap gap-2">
          {invoice.status === "draft" && (
            <Button variant="outline" onClick={() => router.push(`/dashboard/invoices/${id}/edit`)}>
              <Edit className="mr-2 h-4 w-4" /> Edit
            </Button>
          )}
          {/* Opens the New Invoice form prefilled from this one; nothing is created
              until it's saved there. */}
          {invoice.invoice_type !== "credit_note" && (
            <Button variant="outline" onClick={() => router.push(`/dashboard/invoices/new?clone=${id}`)} title="Start a new invoice prefilled from this one">
              <Copy className="mr-2 h-4 w-4" /> Clone
            </Button>
          )}
          <Button variant="outline" onClick={() => handlePreviewPDF()} loading={previewing}>
            <Eye className="mr-2 h-4 w-4" /> Preview
          </Button>
          <Button variant="outline" onClick={() => handleDownloadPDF()} loading={downloading}>
            <FileText className="mr-2 h-4 w-4" /> Download PDF
          </Button>
          <Button variant="outline" onClick={() => handleEmail()} loading={emailing}>
            <Mail className="mr-2 h-4 w-4" /> Email
          </Button>
          <Button variant="outline" onClick={() => shareWhatsApp()} loading={sharing} title="Send this invoice to the customer on WhatsApp">
            <MessageCircle className="mr-2 h-4 w-4 text-success" /> WhatsApp
          </Button>
          <Button variant="outline" onClick={() => window.print()}>
            <Printer className="mr-2 h-4 w-4" /> Print
          </Button>
          {isOwner && invoice?.invoice_type !== "credit_note" && (
            <Button variant="outline" onClick={() => setCreditingNote(true)}>
              Issue credit note
            </Button>
          )}
        </div>
      </div>

      {share && (
        <div className="rounded-md border border-success/40 bg-success/5 p-3 text-sm flex flex-wrap items-center gap-2">
          <MessageCircle className="h-4 w-4 text-success shrink-0" />
          {share.whatsapp_to_customer ? (
            <a href={share.whatsapp_to_customer} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center rounded-md bg-success text-success-foreground px-3 py-1.5 text-sm font-medium hover:opacity-90">
              Send to {invoice.customer_name || "customer"}{share.customer_phone ? ` (${share.customer_phone})` : ""}
            </a>
          ) : (
            <span className="text-muted-foreground">No valid mobile number for this customer —</span>
          )}
          <a href={share.whatsapp_pick_chat} target="_blank" rel="noopener noreferrer" className="underline">Choose chat</a>
          <button type="button" className="underline"
            onClick={() => { navigator.clipboard?.writeText(share.pdf_url).then(() => setCopied(true)).catch(() => {}); }}>
            {copied ? "Link copied" : "Copy link"}
          </button>
          <span className="text-xs text-muted-foreground">Link works for 30 days.</span>
          <button type="button" onClick={() => setShare(null)} className="ml-auto text-muted-foreground hover:text-foreground" title="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {invoice?.invoice_type === "credit_note" && (
        <div className="rounded-md border border-warning/40 bg-warning/5 p-3 text-sm">
          <span className="font-medium">This is a credit note.</span>{" "}
          It reverses an earlier invoice and appears in GSTR-1 Table 9B, reducing the
          reported supply for its period.
          {invoice.credit_note_reason && (
            <span className="block text-muted-foreground mt-1">Reason: {invoice.credit_note_reason}</span>
          )}
        </div>
      )}

      {creditingNote && (
        <SimpleModal
          isOpen={creditingNote}
          title="Issue a credit note"
          onClose={() => setCreditingNote(false)}
          // A typed reason shouldn't vanish on a stray click outside the dialog.
          closeOnBackdropClick={false}
        >
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              This reverses <span className="font-medium">{invoice?.invoice_number}</span> in full and
              gets its own number in the credit-note series. It reduces the taxable value and tax
              reported for the period it is dated in, and appears in GSTR-1 Table 9B.
            </p>
            {creditErr && <p className="text-sm text-destructive">{creditErr}</p>}
            <div>
              <label className="text-sm font-medium block mb-1">Reason *</label>
              <Input
                value={creditReason}
                onChange={(e) => setCreditReason(e.target.value)}
                placeholder="e.g. goods returned, billed in error"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setCreditingNote(false)} disabled={creditBusy}>Cancel</Button>
              <Button onClick={issueCreditNote} loading={creditBusy}>Issue credit note</Button>
            </div>
          </div>
        </SimpleModal>
      )}

      {/* ---------- Document sheet ---------- */}
      <div className="relative border rounded-xl bg-card shadow-sm overflow-hidden">
        {INVOICE_RIBBONS[invoice.status] && (
          <CornerRibbon label={INVOICE_RIBBONS[invoice.status].label} tone={INVOICE_RIBBONS[invoice.status].tone} />
        )}
        {/* Header band */}
        <div className="p-5 md:p-6 border-b bg-muted/30">
          <div className="flex flex-wrap justify-between items-start gap-4">
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">
                {isGst ? "Tax Invoice" : "Bill of Supply"}
              </p>
              <h1 className="text-3xl font-bold tabular-nums">#{invoice.invoice_number}</h1>
              <p className="text-sm text-muted-foreground mt-1">
                {format(new Date(invoice.invoice_date), "dd MMM yyyy")}
                {invoice.place_of_supply && ` · Place of Supply: ${STATE_CODE_TO_NAME[invoice.place_of_supply] ?? ""} (${invoice.place_of_supply})`}
                {isOwner && invoice.invoice_type !== "credit_note" && !editingPos && (
                  <button
                    type="button"
                    title="Change place of supply"
                    className="ml-1.5 inline-flex align-middle text-muted-foreground hover:text-foreground"
                    onClick={() => { setPosValue(invoice.place_of_supply || ""); setPosErr(""); setEditingPos(true); }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </p>
              {editingPos && (
                <div className="mt-2 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                      value={posValue}
                      onChange={(e) => setPosValue(e.target.value)}
                    >
                      <option value="">Select state</option>
                      {Object.entries(STATE_CODE_TO_NAME).sort((a, b) => a[1].localeCompare(b[1])).map(([code, name]) => (
                        <option key={code} value={code}>{name} ({code})</option>
                      ))}
                    </select>
                    <Button size="sm" onClick={() => handleSavePos()} loading={savingPos} disabled={!posValue}>Save</Button>
                    <Button size="sm" variant="outline" onClick={() => setEditingPos(false)} disabled={savingPos}>Cancel</Button>
                  </div>
                  <p className="text-xs text-muted-foreground">Moves the tax between CGST+SGST and IGST. Totals stay the same.</p>
                  {posErr && <p className="text-xs text-destructive">{posErr}</p>}
                </div>
              )}
            </div>
            <StatusBadge tone={toneFor(INVOICE_STATUS_TONES, invoice.status)} className="text-sm px-3 py-1">
              {invoice.status.replace("_", " ").toUpperCase()}
            </StatusBadge>
          </div>

          {/* E-way Bill -- not every invoice needs one (only GST-relevant goods movement
              above the threshold), so it's a quiet, optional field rather than a required
              part of invoice creation -- filled in after the fact once the bill is raised. */}
          <div className="flex items-center gap-2 mt-3 text-sm">
            <Truck className="h-4 w-4 text-muted-foreground" />
            {editingEway ? (
              <>
                <Input
                  value={ewayNumber}
                  onChange={(e) => setEwayNumber(e.target.value)}
                  placeholder="E-way bill number"
                  className="h-8 w-44"
                />
                <Input
                  type="date"
                  value={ewayDate}
                  onChange={(e) => setEwayDate(e.target.value)}
                  className="h-8 w-40"
                />
                <Button size="sm" onClick={() => handleSaveEway()} disabled={savingEway} loading={savingEway}>Save</Button>
                <Button size="sm" variant="outline" onClick={() => setEditingEway(false)} disabled={savingEway}>Cancel</Button>
                {ewayErr && <span className="text-destructive text-xs">{ewayErr}</span>}
              </>
            ) : invoice.eway_bill_number || invoice.eway_bill_date ? (
              <>
                <span className="text-muted-foreground">
                  E-way Bill: <span className="text-foreground font-medium">{invoice.eway_bill_number || "—"}</span>
                  {invoice.eway_bill_date && ` · dated ${format(new Date(invoice.eway_bill_date), "dd MMM yyyy")}`}
                </span>
                {isOwner && (
                  <button
                    type="button"
                    title="Edit e-way bill"
                    onClick={() => { setEwayNumber(invoice.eway_bill_number || ""); setEwayDate(invoice.eway_bill_date || ""); setEwayErr(""); setEditingEway(true); }}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            ) : isOwner ? (
              <button
                type="button"
                onClick={() => { setEwayNumber(""); setEwayDate(""); setEwayErr(""); setEditingEway(true); }}
                className="text-muted-foreground underline text-xs"
              >
                + Add e-way bill
              </button>
            ) : (
              <span className="text-muted-foreground text-xs">No e-way bill on file</span>
            )}
          </div>
        </div>

        <div className="p-5 md:p-6 space-y-6">
          {/* Parties */}
          <div className="grid md:grid-cols-2 gap-4">
            <div className="border rounded-lg p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-muted-foreground mb-2">
                <User className="h-4 w-4" /> Bill To
              </div>
              <p className="text-base font-medium">{invoice.customer_name}</p>
              {invoice.customer_address && <p className="text-sm text-muted-foreground mt-0.5">{invoice.customer_address}</p>}
              {invoice.customer_gst && <p className="text-sm text-muted-foreground mt-0.5">GSTIN: {invoice.customer_gst}</p>}
              {invoice.customer_phone && (
                <p className="text-sm text-muted-foreground mt-0.5 flex items-center gap-1.5">
                  Phone: {invoice.customer_phone}
                  <button type="button" onClick={() => shareWhatsApp()} disabled={sharing} title="Send this invoice on WhatsApp" className="text-success hover:opacity-80 disabled:opacity-50">
                    <MessageCircle className="h-4 w-4" />
                  </button>
                </p>
              )}
              {invoice.customer_email && <p className="text-sm text-muted-foreground mt-0.5">Email: {invoice.customer_email}</p>}
            </div>
            {invoice.shipping_address ? (
              <div className="border rounded-lg p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-muted-foreground mb-2">
                  <Building2 className="h-4 w-4" /> Ship To
                </div>
                <p className="text-sm text-muted-foreground">{invoice.shipping_address}</p>
              </div>
            ) : <div />}
          </div>

          {/* Line items */}
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-muted-foreground">Line Items</div>
            {/* Not gated to draft -- a shipping/packing charge discovered after
                an invoice is already approved is the common case this exists
                for; see POST /api/invoices/[id]/items for the audit trail. */}
            {isOwner && invoice.invoice_type !== "credit_note" && (
              <Button variant="outline" size="sm" onClick={() => setAddingLine(true)}>
                + Add Charge
              </Button>
            )}
          </div>
          <div className="overflow-x-auto max-h-80 overflow-y-auto rounded-md border">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/50 text-left text-muted-foreground">
                  <th className="py-2.5 px-3 font-medium">Description</th>
                  <th className="py-2.5 px-3 font-medium">HSN</th>
                  <th className="py-2.5 px-3 font-medium text-right">Qty</th>
                  <th className="py-2.5 px-3 font-medium text-right">Rate</th>
                  <th className="py-2.5 px-3 font-medium text-right">Base</th>
                  {isGst && <th className="py-2.5 px-3 font-medium text-right">GST</th>}
                  <th className="py-2.5 px-3 font-medium text-right">Amount</th>
                  {isOwner && <th className="py-2.5 px-3 font-medium"></th>}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="border-t">
                    <td className="py-2.5 px-3">{item.description}</td>
                    <td className="py-2.5 px-3 text-muted-foreground whitespace-nowrap">
                      {hsnEdit && hsnEdit.id === item.id ? (
                        <span className="inline-flex flex-col gap-1">
                          <span className="inline-flex items-center gap-1">
                            <Input
                              value={hsnEdit.code}
                              onChange={(e) => setHsnEdit({ id: item.id, code: e.target.value.replace(/\D/g, "").slice(0, 8) })}
                              className="w-24 h-7" inputMode="numeric" aria-label="HSN" autoFocus
                            />
                            <Button size="sm" className="h-7" onClick={() => handleSaveHsn()} loading={savingHsn} disabled={hsnEdit.code.length < 4}>Save</Button>
                            <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setHsnEdit(null)} disabled={savingHsn}><X className="h-3.5 w-3.5" /></Button>
                          </span>
                          {hsnErr && <span className="text-xs text-destructive whitespace-normal">{hsnErr}</span>}
                        </span>
                      ) : (
                        <>
                          {item.hsn_code || "-"}
                          {isOwner && invoice.invoice_type !== "credit_note" && (
                            <button
                              type="button" title="Change HSN on this line"
                              className="ml-1.5 inline-flex align-middle text-muted-foreground hover:text-foreground"
                              onClick={() => { setHsnErr(""); setHsnEdit({ id: item.id, code: item.hsn_code || "" }); }}
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          )}
                        </>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">{item.quantity}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums">{money(item.rate)}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums">{money(lineBase(item))}</td>
                    {isGst && (
                      <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap text-xs">
                        {item.gst_type === "IGST" ? (
                          <div>IGST {Number(item.gst_rate)}% {money(item.igst_amount)}</div>
                        ) : item.gst_type ? (
                          <>
                            <div>CGST {Number(item.gst_rate) / 2}% {money(item.cgst_amount)}</div>
                            <div>SGST {Number(item.gst_rate) / 2}% {money(item.sgst_amount)}</div>
                          </>
                        ) : "-"}
                      </td>
                    )}
                    <td className="py-2.5 px-3 text-right tabular-nums font-medium">{money(item.amount)}</td>
                    {isOwner && (
                      <td className="py-2.5 px-3 text-right">
                        {item.sale_id && items.length > 1 && (
                          <button
                            type="button"
                            title="Remove this item from the invoice"
                            onClick={() => { setRemoveErr(""); setRemovingItem(item); }}
                            className="text-muted-foreground hover:text-destructive"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals */}
          <div className="flex justify-end">
            <div className="w-full max-w-xs space-y-1.5">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Subtotal</span>
                <span className="tabular-nums">{money(invoice.subtotal)}</span>
              </div>
              {isIntra && (
                <>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">CGST</span>
                    <span className="tabular-nums">{money(sumOf("cgst_amount"))}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">SGST</span>
                    <span className="tabular-nums">{money(sumOf("sgst_amount"))}</span>
                  </div>
                </>
              )}
              {hasIgst && (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">IGST</span>
                  <span className="tabular-nums">{money(sumOf("igst_amount"))}</span>
                </div>
              )}
              {!isGst && (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Total GST</span>
                  <span className="tabular-nums">{money(invoice.total_gst)}</span>
                </div>
              )}
              <div className="flex justify-between text-lg font-bold border-t pt-2 mt-1">
                <span>Grand Total</span>
                <span className="tabular-nums">{money(invoice.grand_total)}</span>
              </div>
            </div>
          </div>

          {/* Notes / terms / bank */}
          {(invoice.notes || invoice.terms_conditions || invoice.bank_details) && (
            <div className="grid md:grid-cols-3 gap-4 border-t pt-6">
              {invoice.notes && (
                <div>
                  <h3 className="text-sm font-semibold mb-1">Notes</h3>
                  <p className="text-sm text-muted-foreground whitespace-pre-line">{invoice.notes}</p>
                </div>
              )}
              {invoice.terms_conditions && (
                <div>
                  <h3 className="text-sm font-semibold mb-1">Terms & Conditions</h3>
                  <p className="text-sm text-muted-foreground whitespace-pre-line">{invoice.terms_conditions}</p>
                </div>
              )}
              {invoice.bank_details && (
                <div>
                  <h3 className="text-sm font-semibold mb-1 flex items-center gap-1.5"><Landmark className="h-3.5 w-3.5" /> Bank Details</h3>
                  <p className="text-sm text-muted-foreground whitespace-pre-line">{invoice.bank_details}</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {previewUrl && (
        <PdfPreviewDialog url={previewUrl} title={`Invoice ${invoice.invoice_number}`} onClose={() => { URL.revokeObjectURL(previewUrl); setPreviewUrl(null); }} />
      )}

      {removingItem && (
        <ReasonConfirmDialog
          open={!!removingItem}
          onOpenChange={(o) => !o && setRemovingItem(null)}
          title="Remove this item from the invoice?"
          description={`"${removingItem.description}" (${money(removingItem.amount)}) will be un-invoiced -- the sale itself stays intact and becomes available again to invoice separately later. Invoice totals will be recomputed from the remaining items.`}
          confirmLabel="Remove Item"
          error={removeErr}
          onConfirm={handleRemoveItem}
        />
      )}

      {addingLine && (
        <AddInvoiceLineDialog
          invoiceId={id}
          defaultGstRate={items[0]?.gst_rate ?? 18}
          onClose={() => setAddingLine(false)}
          onAdded={fetchInvoice}
        />
      )}
    </div>
  );
}

export default function ViewInvoicePageGuarded() {
  return (
    <RequirePageAccess pageKey="invoices">
      <ViewInvoicePage />
    </RequirePageAccess>
  );
}
