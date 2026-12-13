"use client";

import { useEffect, useMemo, useState } from "react";
import { Copy, Download, FileSpreadsheet, Loader2, MessageCircle, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

// Customer ledger / statement of account (GET /api/customers/[id]/ledger).
// Debit = each invoice (or un-invoiced sale), Credit = each receipt from the
// sale_payments ledger, with a running Dr/Cr balance and an opening balance
// carried in from earlier years. The item-wise GST detail of every invoice is
// an annexure (second Excel sheet / PDF pages). Downloads carry Digitalbluez's
// letterhead. No cost, vendor or margin field is involved anywhere.

interface LedgerRow {
  id: string; date: string | null; fy: string; invoice_number: string | null; invoice_date: string | null;
  billed_by: string | null; item: string; asset_number: string | null; serial_number: string | null;
  hsn: string | null; qty: number; rate: number; taxable: number; gst_rate: number;
  cgst: number; sgst: number; igst: number; gst: number; total: number; paid: number; due: number;
  payment_status: string | null;
}
interface Payment { id: string; date: string; amount: number; account: string | null; note: string | null; sale_id: string; invoice_number: string | null }
interface LedgerCustomer { customer_name: string; gst_number: string | null; phone: string | null; email: string | null; address: string | null; state: string | null }
interface Company { name: string; address: string | null; gstin: string | null; contact: string | null; logo: { dataUrl: string; format: string } | null }
interface LedgerData { customer: LedgerCustomer; rows: LedgerRow[]; payments: Payment[]; company: Company | null }

interface Entry { key: string; date: string; particulars: string; vchType: string; vchNo: string; debit: number; credit: number; balance: number }
type Sums = Pick<LedgerRow, "qty" | "taxable" | "cgst" | "sgst" | "igst" | "gst" | "total">;

const r2 = (n: number) => Math.round(n * 100) / 100;
const inr = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "");
const drcr = (n: number) => (Math.abs(n) < 0.005 ? "0.00" : `${inr(Math.abs(n))} ${n > 0 ? "Dr" : "Cr"}`);
const today = () => new Date().toISOString().slice(0, 10);
const fyRange = (fy: string) => { const y = Number(fy.slice(0, 4)); return { from: `${y}-04-01`, to: `${y + 1}-03-31` }; };

const SUM_KEYS: (keyof Sums)[] = ["qty", "taxable", "cgst", "sgst", "igst", "gst", "total"];
const sum = (rows: LedgerRow[]): Sums => {
  const s = Object.fromEntries(SUM_KEYS.map((k) => [k, 0])) as Sums;
  for (const r of rows) for (const k of SUM_KEYS) s[k] += r[k];
  for (const k of SUM_KEYS) s[k] = r2(s[k]);
  return s;
};

// Every debit/credit entry over the customer's whole history, oldest first.
function buildEntries(data: LedgerData): Omit<Entry, "balance">[] {
  const out: Omit<Entry, "balance">[] = [];
  const byInvoice = new Map<string, LedgerRow[]>();
  for (const r of data.rows) {
    if (!r.date) continue;
    const k = r.invoice_number ? `inv:${r.invoice_number}` : `sale:${r.id}`;
    byInvoice.set(k, [...(byInvoice.get(k) || []), r]);
  }
  for (const [k, rs] of byInvoice) {
    const inv = rs[0].invoice_number;
    const date = rs.find((r) => r.invoice_date)?.invoice_date || rs.map((r) => r.date!).sort()[0];
    const items = rs.map((r) => `${r.item || "Item"}${r.qty > 1 ? ` x ${r.qty}` : ""}${r.serial_number ? ` (SN ${r.serial_number})` : ""}`);
    out.push({
      key: k, date, vchType: inv ? "Sales" : "Sales (not invoiced)", vchNo: inv || "",
      particulars: `To Sales: ${items.join("; ")}`, debit: r2(rs.reduce((a, r) => a + r.total, 0)), credit: 0,
    });
  }
  for (const p of data.payments) {
    const acc = p.account || "";
    const adjustment = /trade-?in|credit/i.test(acc);
    out.push({
      key: `pay:${p.id}`, date: p.date, vchType: adjustment ? "Journal" : "Receipt", vchNo: p.invoice_number ? `Agst ${p.invoice_number}` : "",
      particulars: `By ${adjustment ? `${acc} adjustment` : `Payment received${acc ? ` (${acc})` : ""}`}${p.note ? `: ${p.note}` : ""}`,
      debit: 0, credit: p.amount,
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || (b.debit - a.debit) || a.vchNo.localeCompare(b.vchNo));
}

export default function CustomerLedgerDialog({ customerId, customerName }: { customerId: string; customerName: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<LedgerData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fy, setFy] = useState("all");
  const [view, setView] = useState<"statement" | "items">("statement");
  const [busy, setBusy] = useState<"xlsx" | "pdf" | "share" | null>(null);
  const [share, setShare] = useState<{ link: string; whatsapp_to_customer: string | null; whatsapp_pick_chat: string } | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  // A link is for one period's statement -- picking another FY needs a new one.
  useEffect(() => { setShare(null); setShareError(null); }, [fy, open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setData(null); setError(null);
    apiFetch(`/api/customers/${customerId}/ledger`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) setError(body.error || "Couldn't load the ledger.");
        else setData(body);
      })
      .catch(() => !cancelled && setError("Couldn't load the ledger."));
    return () => { cancelled = true; };
  }, [open, customerId]);

  const allEntries = useMemo(() => (data ? buildEntries(data) : []), [data]);
  const years = useMemo(() => {
    const s = new Set<string>();
    for (const e of allEntries) { const y = Number(e.date.slice(0, 4)), m = Number(e.date.slice(5, 7)); const fy0 = m >= 4 ? y : y - 1; s.add(`${fy0}-${String((fy0 + 1) % 100).padStart(2, "0")}`); }
    return [...s].sort().reverse();
  }, [allEntries]);

  const statement = useMemo(() => {
    const from = fy === "all" ? (allEntries[0]?.date || today()) : fyRange(fy).from;
    const to = fy === "all" ? today() : fyRange(fy).to;
    let bal = 0;
    for (const e of allEntries) if (e.date < from) bal += e.debit - e.credit;
    const opening = r2(bal);
    const entries: Entry[] = [];
    for (const e of allEntries) {
      if (e.date < from || e.date > to) continue;
      bal += e.debit - e.credit;
      entries.push({ ...e, balance: r2(bal) });
    }
    const debit = r2(entries.reduce((a, e) => a + e.debit, 0));
    const credit = r2(entries.reduce((a, e) => a + e.credit, 0));
    return { from, to, opening, entries, debit, credit, closing: r2(opening + debit - credit) };
  }, [allEntries, fy]);

  const itemRows = useMemo(() => (data?.rows || []).filter((r) => r.date && r.date >= statement.from && r.date <= statement.to), [data, statement]);
  const itemSums = useMemo(() => sum(itemRows), [itemRows]);

  const fileBase = `Ledger - ${customerName.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim()}${fy === "all" ? "" : ` - FY ${fy}`}`;
  const periodLabel = `${fmtDate(statement.from)} to ${fmtDate(statement.to)}`;

  const downloadXlsx = async () => {
    if (!data) return;
    setBusy("xlsx");
    try {
      const XLSX = await import("xlsx");
      const c = data.customer, co = data.company;
      const head: (string | number)[][] = [
        ...(co ? [[co.name], [co.address || ""], [co.gstin ? `GSTIN: ${co.gstin}` : ""]] : []),
        [], ["Statement of Account"], ["Ledger of", c.customer_name], ["GSTIN", c.gst_number || ""], ["Address", c.address || ""], ["Period", periodLabel], [],
      ];
      const led: (string | number)[][] = [...head, ["Date", "Particulars", "Vch Type", "Vch No.", "Debit", "Credit", "Balance"]];
      led.push([fmtDate(statement.from), "Opening Balance", "", "", statement.opening > 0 ? statement.opening : "", statement.opening < 0 ? -statement.opening : "", drcr(statement.opening)]);
      for (const e of statement.entries) led.push([fmtDate(e.date), e.particulars, e.vchType, e.vchNo, e.debit || "", e.credit || "", drcr(e.balance)]);
      led.push(["", "Total", "", "", statement.debit, statement.credit, ""]);
      led.push([fmtDate(statement.to), "Closing Balance", "", "", "", "", drcr(statement.closing)]);
      const ws1 = XLSX.utils.aoa_to_sheet(led);
      ws1["!cols"] = [{ wch: 13 }, { wch: 70 }, { wch: 18 }, { wch: 22 }, { wch: 13 }, { wch: 13 }, { wch: 16 }];

      const cols = ["Date", "Invoice No.", "Invoice Date", "Billed By", "Item", "Asset No.", "Serial No.", "HSN/SAC", "Qty", "Rate", "Taxable Value", "GST %", "CGST", "SGST", "IGST", "Total GST", "Invoice Total"];
      const det: (string | number)[][] = [...head.slice(0, -1), ["Annexure: invoice details"], [], cols];
      for (const r of itemRows) det.push([fmtDate(r.date), r.invoice_number || "", fmtDate(r.invoice_date), r.billed_by || "", r.item, r.asset_number || "", r.serial_number || "", r.hsn || "", r.qty, r.rate, r.taxable, r.gst_rate, r.cgst, r.sgst, r.igst, r.gst, r.total]);
      det.push(["Total", "", "", "", "", "", "", "", itemSums.qty, "", itemSums.taxable, "", itemSums.cgst, itemSums.sgst, itemSums.igst, itemSums.gst, itemSums.total]);
      const ws2 = XLSX.utils.aoa_to_sheet(det);
      ws2["!cols"] = cols.map((h) => ({ wch: h === "Item" ? 40 : h === "Serial No." || h === "Invoice No." ? 18 : 12 }));

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws1, "Ledger");
      XLSX.utils.book_append_sheet(wb, ws2, "Invoice Details");
      XLSX.writeFile(wb, `${fileBase}.xlsx`);
    } finally { setBusy(null); }
  };

  // The statement PDF, shared by Download and Share on WhatsApp.
  const buildPdf = async () => {
    if (!data) return null;
    {
      const { jsPDF } = await import("jspdf");
      const autoTable = (await import("jspdf-autotable")).default;
      const doc = new jsPDF({ unit: "pt", format: "a4" });
      const c = data.customer, co = data.company;
      const M = 36;

      // Letterhead: logo left, company name/address/GSTIN beside it.
      const letterhead = () => {
        const W = doc.internal.pageSize.getWidth();
        let x = M, top = 30, h = 0;
        if (co?.logo) {
          try {
            const p = doc.getImageProperties(co.logo.dataUrl);
            const s = Math.min(110 / p.width, 48 / p.height);
            doc.addImage(co.logo.dataUrl, co.logo.format, M, top, p.width * s, p.height * s, undefined, 'FAST');
            x = M + p.width * s + 12; h = p.height * s;
          } catch { /* render without the logo */ }
        }
        doc.setFont("helvetica", "bold"); doc.setFontSize(13);
        doc.text(co?.name || "Digitalbluez", x, top + 12);
        doc.setFont("helvetica", "normal"); doc.setFontSize(8);
        let y = top + 24;
        for (const line of [co?.address, co?.gstin && `GSTIN: ${co.gstin}`, co?.contact].filter(Boolean) as string[]) {
          for (const l of doc.splitTextToSize(line, W - x - M)) { doc.text(l, x, y); y += 10; }
        }
        const bottom = Math.max(top + h, y) + 4;
        doc.setDrawColor(150); doc.line(M, bottom, W - M, bottom);
        return bottom + 16;
      };

      let y = letterhead();
      const W = doc.internal.pageSize.getWidth();
      doc.setFont("helvetica", "bold"); doc.setFontSize(12);
      doc.text("STATEMENT OF ACCOUNT", W / 2, y, { align: "center" });
      y += 18;
      doc.setFontSize(9); doc.text("Ledger of:", M, y);
      doc.setFont("helvetica", "normal");
      doc.text(`Period: ${periodLabel}`, W - M, y, { align: "right" });
      doc.text(`Date: ${fmtDate(today())}`, W - M, y + 11, { align: "right" });
      y += 11;
      doc.setFont("helvetica", "bold"); doc.text(c.customer_name, M, y); doc.setFont("helvetica", "normal");
      y += 11;
      for (const line of [c.address, c.gst_number && `GSTIN: ${c.gst_number}`, c.phone && `Phone: ${c.phone}`].filter(Boolean) as string[]) {
        for (const l of doc.splitTextToSize(line, W / 2)) { doc.text(l, M, y); y += 10; }
      }

      const body: string[][] = [
        [fmtDate(statement.from), "Opening Balance", "", "", statement.opening > 0 ? inr(statement.opening) : "", statement.opening < 0 ? inr(-statement.opening) : "", drcr(statement.opening)],
        ...statement.entries.map((e) => [fmtDate(e.date), e.particulars, e.vchType, e.vchNo, e.debit ? inr(e.debit) : "", e.credit ? inr(e.credit) : "", drcr(e.balance)]),
      ];
      const bold = new Set([0]);
      autoTable(doc, {
        startY: y + 8,
        head: [["Date", "Particulars", "Vch Type", "Vch No.", "Debit (Rs)", "Credit (Rs)", "Balance (Rs)"]],
        body,
        foot: [
          ["", "Total", "", "", inr(statement.debit), inr(statement.credit), ""],
          [fmtDate(statement.to), "Closing Balance", "", "", "", "", drcr(statement.closing)],
        ],
        theme: "grid", showFoot: "lastPage",
        styles: { fontSize: 7.5, cellPadding: 3, valign: "top" },
        headStyles: { fillColor: [33, 37, 41] }, footStyles: { fillColor: [235, 235, 235], textColor: 20 },
        columnStyles: { 0: { cellWidth: 56 }, 1: { cellWidth: "auto" }, 2: { cellWidth: 52 }, 3: { cellWidth: 80 }, 4: { cellWidth: 62, halign: "right" }, 5: { cellWidth: 62, halign: "right" }, 6: { cellWidth: 72, halign: "right" } },
        didParseCell: (h) => {
          if (h.section === "body" && bold.has(h.row.index)) h.cell.styles.fontStyle = "bold";
          if (h.section === "foot" && h.column.index >= 4) h.cell.styles.halign = "right";
        },
        margin: { left: M, right: M, bottom: 40 },
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let after = ((doc as any).lastAutoTable?.finalY ?? y) + 16;
      doc.setFontSize(9);
      doc.text(statement.closing > 0.005 ? `Balance payable by you: Rs ${inr(statement.closing)}` : statement.closing < -0.005 ? `Balance in your favour: Rs ${inr(-statement.closing)}` : "No balance outstanding.", M, after);
      after += 12;

      // Annexure: item-wise invoice details, landscape.
      if (itemRows.length) {
        doc.addPage("a4", "landscape");
        const ay = letterhead();
        doc.setFont("helvetica", "bold"); doc.setFontSize(11);
        doc.text(`Annexure: Invoice Details (${periodLabel})`, M, ay);
        doc.setFont("helvetica", "normal");
        autoTable(doc, {
          startY: ay + 8,
          head: [["Date", "Invoice No.", "Item", "Serial No.", "HSN", "Qty", "Taxable", "GST %", "CGST", "SGST", "IGST", "Total GST", "Total"]],
          body: itemRows.map((r) => [fmtDate(r.date), r.invoice_number || "Not invoiced", r.item, r.serial_number || "", r.hsn || "", String(r.qty), inr(r.taxable), r.gst_rate ? `${r.gst_rate}%` : "", inr(r.cgst), inr(r.sgst), inr(r.igst), inr(r.gst), inr(r.total)]),
          foot: [["Total", "", "", "", "", String(itemSums.qty), inr(itemSums.taxable), "", inr(itemSums.cgst), inr(itemSums.sgst), inr(itemSums.igst), inr(itemSums.gst), inr(itemSums.total)]],
          theme: "grid", showFoot: "lastPage",
          styles: { fontSize: 7, cellPadding: 3 }, headStyles: { fillColor: [33, 37, 41] }, footStyles: { fillColor: [235, 235, 235], textColor: 20 },
          columnStyles: Object.fromEntries([5, 6, 7, 8, 9, 10, 11, 12].map((i) => [i, { halign: "right" }])),
          didParseCell: (h) => { if (h.section === "foot" && h.column.index >= 5) h.cell.styles.halign = "right"; },
          margin: { left: M, right: M, bottom: 40 },
        });
      }

      // Footer on every page.
      const pages = doc.getNumberOfPages();
      for (let i = 1; i <= pages; i++) {
        doc.setPage(i);
        const pw = doc.internal.pageSize.getWidth(), ph = doc.internal.pageSize.getHeight();
        doc.setFontSize(7); doc.setTextColor(120);
        doc.text("This is a computer-generated statement and does not require a signature.", M, ph - 20);
        doc.text(`Page ${i} of ${pages}`, pw - M, ph - 20, { align: "right" });
        doc.setTextColor(0);
      }
      return doc;
    }
  };

  const downloadPdf = async () => {
    setBusy("pdf");
    try { (await buildPdf())?.save(`${fileBase}.pdf`); } finally { setBusy(null); }
  };

  const shareWhatsApp = async () => {
    setBusy("share"); setShare(null); setShareError(null);
    try {
      const doc = await buildPdf();
      if (!doc) return;
      const form = new FormData();
      form.append("pdf", doc.output("blob"), `${fileBase}.pdf`);
      form.append("period", periodLabel);
      form.append("closing", drcr(statement.closing));
      const res = await apiFetch(`/api/customers/${customerId}/ledger/share`, { method: "POST", body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) setShareError(body.error || "Couldn't create the share link.");
      else setShare(body);
    } catch {
      setShareError("Couldn't create the share link.");
    } finally { setBusy(null); }
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ScrollText className="mr-1.5 h-3.5 w-3.5" /> Ledger
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Statement of Account · {customerName}</DialogTitle>
          </DialogHeader>
          {error ? <p className="text-sm text-destructive">{error}</p> : !data ? (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading ledger…</p>
          ) : allEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">No purchases recorded for this customer.</p>
          ) : (
            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Select value={fy} onValueChange={setFy}>
                  <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All financial years</SelectItem>
                    {years.map((y) => <SelectItem key={y} value={y}>FY {y}</SelectItem>)}
                  </SelectContent>
                </Select>
                <div className="flex rounded-md border p-0.5 text-xs">
                  {(["statement", "items"] as const).map((v) => (
                    <button key={v} type="button" onClick={() => setView(v)}
                      className={cn("rounded px-2.5 py-1", view === v ? "bg-muted font-medium" : "text-muted-foreground")}>
                      {v === "statement" ? "Statement" : "Invoice details"}
                    </button>
                  ))}
                </div>
                <div className="ml-auto flex gap-2">
                  <Button variant="outline" size="sm" disabled={!!busy} onClick={downloadXlsx}>
                    {busy === "xlsx" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" />} Excel
                  </Button>
                  <Button variant="outline" size="sm" disabled={!!busy} onClick={downloadPdf}>
                    {busy === "pdf" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />} PDF
                  </Button>
                  <Button variant="outline" size="sm" disabled={!!busy} onClick={shareWhatsApp}>
                    {busy === "share" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <MessageCircle className="mr-1.5 h-3.5 w-3.5" />} Share on WhatsApp
                  </Button>
                </div>
              </div>

              {shareError && <p className="text-xs text-destructive">{shareError}</p>}
              {share && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-green-600/30 bg-green-600/5 px-3 py-2 text-xs">
                  <span className="mr-auto min-w-0 break-all">PDF link ready (valid 30 days): <a href={share.link} target="_blank" rel="noreferrer" className="underline">{share.link}</a></span>
                  <Button variant="ghost" size="sm" onClick={() => { navigator.clipboard?.writeText(share.link).then(() => toast.success("Link copied")).catch(() => {}); }}>
                    <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy
                  </Button>
                  {share.whatsapp_to_customer && (
                    <Button size="sm" asChild><a href={share.whatsapp_to_customer} target="_blank" rel="noreferrer">Send to {data.customer.phone}</a></Button>
                  )}
                  <Button variant={share.whatsapp_to_customer ? "outline" : "default"} size="sm" asChild>
                    <a href={share.whatsapp_pick_chat} target="_blank" rel="noreferrer">{share.whatsapp_to_customer ? "Choose chat" : "Open WhatsApp"}</a>
                  </Button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                {([["Opening", drcr(statement.opening)], ["Debit (billed)", inr(statement.debit)], ["Credit (received)", inr(statement.credit)], ["Closing", drcr(statement.closing)]] as const).map(([k, v]) => (
                  <div key={k} className="rounded-md border px-3 py-2">
                    <div className="text-muted-foreground">{k}</div>
                    <div className={cn("font-medium tabular-nums", k === "Closing" && statement.closing > 0.5 && "text-destructive")}>₹{v}</div>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">Period: {periodLabel}</p>

              {view === "statement" ? (
                <>
                  <div className="hidden overflow-x-auto rounded-md border md:block">
                    <table className="w-full text-xs">
                      <thead className="bg-muted/50 text-muted-foreground">
                        <tr>
                          <th className="px-2.5 py-1.5 text-left font-medium">Date</th>
                          <th className="px-2.5 py-1.5 text-left font-medium">Particulars</th>
                          <th className="px-2.5 py-1.5 text-left font-medium">Vch Type</th>
                          <th className="px-2.5 py-1.5 text-left font-medium">Vch No.</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">Debit</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">Credit</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        <tr className="bg-muted/20 font-medium">
                          <td className="whitespace-nowrap px-2.5 py-1.5">{fmtDate(statement.from)}</td>
                          <td className="px-2.5 py-1.5" colSpan={5}>Opening Balance</td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">{drcr(statement.opening)}</td>
                        </tr>
                        {statement.entries.map((e) => (
                          <tr key={e.key} className="align-top">
                            <td className="whitespace-nowrap px-2.5 py-1.5">{fmtDate(e.date)}</td>
                            <td className="px-2.5 py-1.5 break-words">{e.particulars}</td>
                            <td className="whitespace-nowrap px-2.5 py-1.5">{e.vchType}</td>
                            <td className="whitespace-nowrap px-2.5 py-1.5">{e.vchNo}</td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">{e.debit ? inr(e.debit) : ""}</td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">{e.credit ? inr(e.credit) : ""}</td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">{drcr(e.balance)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-muted/30 font-medium">
                        <tr>
                          <td className="px-2.5 py-1.5" colSpan={4}>Total</td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums">{inr(statement.debit)}</td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums">{inr(statement.credit)}</td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">{drcr(statement.closing)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  <ul className="divide-y rounded-md border text-xs md:hidden">
                    <li className="flex justify-between bg-muted/20 px-3 py-2 font-medium"><span>Opening Balance</span><span className="tabular-nums">{drcr(statement.opening)}</span></li>
                    {statement.entries.map((e) => (
                      <li key={e.key} className="space-y-0.5 px-3 py-2">
                        <div className="flex justify-between gap-2 text-muted-foreground">
                          <span>{fmtDate(e.date)} · {e.vchType}{e.vchNo ? ` · ${e.vchNo}` : ""}</span>
                        </div>
                        <div className="break-words">{e.particulars}</div>
                        <div className="flex justify-between gap-2 tabular-nums">
                          <span>{e.debit ? `Dr ₹${inr(e.debit)}` : `Cr ₹${inr(e.credit)}`}</span>
                          <span className="text-muted-foreground">Bal {drcr(e.balance)}</span>
                        </div>
                      </li>
                    ))}
                    <li className="flex justify-between bg-muted/30 px-3 py-2 font-medium"><span>Closing Balance</span><span className="tabular-nums">{drcr(statement.closing)}</span></li>
                  </ul>
                </>
              ) : (
                <div className="rounded-md border">
                  <ul className="divide-y text-xs">
                    {itemRows.map((r) => (
                      <li key={r.id} className="space-y-0.5 px-3 py-2">
                        <div className="flex justify-between gap-3">
                          <span className="min-w-0">
                            <span className="text-muted-foreground">{fmtDate(r.date)}</span>
                            <span className="ml-2 font-medium">{r.invoice_number || "Not invoiced"}</span>
                            <span className="ml-2 break-words">{r.item}{r.qty > 1 ? ` × ${r.qty}` : ""}</span>
                          </span>
                          <span className="shrink-0 font-medium tabular-nums">₹{inr(r.total)}</span>
                        </div>
                        <div className="flex flex-wrap gap-x-3 text-muted-foreground tabular-nums">
                          {r.serial_number && <span>SN {r.serial_number}</span>}
                          {r.hsn && <span>HSN {r.hsn}</span>}
                          <span>Taxable ₹{inr(r.taxable)}</span>
                          {r.gst > 0 && <span>GST {r.gst_rate}%: {r.igst ? `IGST ₹${inr(r.igst)}` : `CGST ₹${inr(r.cgst)} + SGST ₹${inr(r.sgst)}`}</span>}
                          {r.billed_by && <span>{r.billed_by}</span>}
                        </div>
                      </li>
                    ))}
                  </ul>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 border-t bg-muted/30 px-3 py-2 text-xs tabular-nums sm:grid-cols-3">
                    {([["Taxable", itemSums.taxable], ["CGST", itemSums.cgst], ["SGST", itemSums.sgst], ["IGST", itemSums.igst], ["Total GST", itemSums.gst], ["Total", itemSums.total]] as const).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-2"><span className="text-muted-foreground">{k}</span><span className={cn(k === "Total" && "font-medium")}>₹{inr(v)}</span></div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
