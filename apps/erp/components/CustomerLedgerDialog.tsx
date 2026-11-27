"use client";

import { useEffect, useMemo, useState } from "react";
import { Download, FileSpreadsheet, Loader2, ScrollText } from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

// Customer ledger (GET /api/customers/[id]/ledger): every product bought, by
// financial year, with the invoice-line figures, and a download as Excel or
// PDF to share with the customer. On screen each line is a stacked row (no
// sideways-scrolling table); the downloads carry every column.

interface LedgerRow {
  id: string; date: string | null; fy: string; invoice_number: string | null; invoice_date: string | null;
  billed_by: string | null; item: string; asset_number: string | null; serial_number: string | null;
  hsn: string | null; qty: number; rate: number; taxable: number; gst_rate: number;
  cgst: number; sgst: number; igst: number; gst: number; total: number; paid: number; due: number;
  payment_status: string | null;
}
interface LedgerCustomer {
  customer_name: string; gst_number: string | null; phone: string | null; email: string | null; address: string | null; state: string | null;
}
type Sums = Pick<LedgerRow, "qty" | "taxable" | "cgst" | "sgst" | "igst" | "gst" | "total" | "paid" | "due">;

const SUM_KEYS: (keyof Sums)[] = ["qty", "taxable", "cgst", "sgst", "igst", "gst", "total", "paid", "due"];
const sum = (rows: LedgerRow[]): Sums => {
  const s = Object.fromEntries(SUM_KEYS.map((k) => [k, 0])) as Sums;
  for (const r of rows) for (const k of SUM_KEYS) s[k] += r[k];
  for (const k of SUM_KEYS) s[k] = Math.round(s[k] * 100) / 100;
  return s;
};
const inr = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d: string | null) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "");

const COLUMNS = [
  "Date", "FY", "Invoice No.", "Invoice Date", "Billed By", "Item", "Asset No.", "Serial No.", "HSN/SAC",
  "Qty", "Rate", "Taxable Value", "GST %", "CGST", "SGST", "IGST", "Total GST", "Invoice Total", "Received", "Balance Due", "Status",
];
const rowCells = (r: LedgerRow) => [
  fmtDate(r.date), r.fy, r.invoice_number || "", fmtDate(r.invoice_date), r.billed_by || "", r.item, r.asset_number || "", r.serial_number || "",
  r.hsn || "", r.qty, r.rate, r.taxable, r.gst_rate, r.cgst, r.sgst, r.igst, r.gst, r.total, r.paid, r.due, r.payment_status || "",
];
const totalCells = (label: string, s: Sums) => [
  label, "", "", "", "", "", "", "", "", s.qty, "", s.taxable, "", s.cgst, s.sgst, s.igst, s.gst, s.total, s.paid, s.due, "",
];

export default function CustomerLedgerDialog({ customerId, customerName }: { customerId: string; customerName: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ customer: LedgerCustomer; rows: LedgerRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fy, setFy] = useState("all");
  const [busy, setBusy] = useState<"xlsx" | "pdf" | null>(null);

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

  const years = useMemo(() => Array.from(new Set((data?.rows || []).map((r) => r.fy).filter(Boolean))).sort().reverse(), [data]);
  // Oldest first within the statement, grouped by financial year.
  const groups = useMemo(() => {
    const rows = (data?.rows || []).filter((r) => fy === "all" || r.fy === fy);
    const byFy = new Map<string, LedgerRow[]>();
    for (const r of rows) byFy.set(r.fy, [...(byFy.get(r.fy) || []), r]);
    return [...byFy.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([year, rs]) => ({ fy: year, rows: rs, sums: sum(rs) }));
  }, [data, fy]);
  const grand = useMemo(() => sum(groups.flatMap((g) => g.rows)), [groups]);

  const fileBase = `Ledger - ${customerName.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim()}${fy === "all" ? "" : ` - FY ${fy}`}`;
  const periodLabel = fy === "all" ? "All financial years" : `Financial year ${fy}`;

  const downloadXlsx = async () => {
    if (!data) return;
    setBusy("xlsx");
    try {
      const XLSX = await import("xlsx");
      const c = data.customer;
      const aoa: (string | number)[][] = [
        ["Customer Ledger"], ["Customer", c.customer_name], ["GSTIN", c.gst_number || ""], ["Phone", c.phone || ""],
        ["Address", c.address || ""], ["Period", periodLabel], [], COLUMNS,
      ];
      for (const g of groups) {
        for (const r of g.rows) aoa.push(rowCells(r));
        if (groups.length > 1) aoa.push(totalCells(`Total FY ${g.fy}`, g.sums));
      }
      aoa.push(totalCells("Grand Total", grand));
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws["!cols"] = COLUMNS.map((h) => ({ wch: h === "Item" ? 40 : h === "Serial No." ? 16 : 12 }));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Ledger");
      XLSX.writeFile(wb, `${fileBase}.xlsx`);
    } finally { setBusy(null); }
  };

  const downloadPdf = async () => {
    if (!data) return;
    setBusy("pdf");
    try {
      const { jsPDF } = await import("jspdf");
      const autoTable = (await import("jspdf-autotable")).default;
      const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
      const c = data.customer;
      doc.setFontSize(14); doc.text("Customer Ledger", 30, 34);
      doc.setFontSize(9);
      const info = [
        c.customer_name, c.gst_number && `GSTIN: ${c.gst_number}`, c.phone && `Phone: ${c.phone}`, c.address,
        `${periodLabel} · Generated ${fmtDate(new Date().toISOString().slice(0, 10))}`,
      ].filter(Boolean) as string[];
      let y = 50;
      for (const line of info) { for (const l of doc.splitTextToSize(line, 780)) { doc.text(l, 30, y); y += 12; } }
      // PDF drops FY/Billed By/Status to fit A4 landscape; Excel has every column.
      const head = ["Date", "Invoice No.", "Item", "Serial No.", "HSN", "Qty", "Taxable", "GST %", "CGST", "SGST", "IGST", "Total", "Received", "Due"];
      const line = (r: LedgerRow) => [fmtDate(r.date), r.invoice_number || "", r.item, r.serial_number || "", r.hsn || "", String(r.qty), inr(r.taxable), r.gst_rate ? `${r.gst_rate}%` : "", inr(r.cgst), inr(r.sgst), inr(r.igst), inr(r.total), inr(r.paid), inr(r.due)];
      const tot = (label: string, s: Sums) => [label, "", "", "", "", String(s.qty), inr(s.taxable), "", inr(s.cgst), inr(s.sgst), inr(s.igst), inr(s.total), inr(s.paid), inr(s.due)];
      const body: { content: string[]; total: boolean }[] = [];
      for (const g of groups) {
        for (const r of g.rows) body.push({ content: line(r), total: false });
        if (groups.length > 1) body.push({ content: tot(`Total FY ${g.fy}`, g.sums), total: true });
      }
      body.push({ content: tot("Grand Total", grand), total: true });
      autoTable(doc, {
        startY: y + 6, head: [head], body: body.map((b) => b.content), theme: "grid",
        styles: { fontSize: 7, cellPadding: 3 }, headStyles: { fillColor: [40, 40, 40] },
        columnStyles: Object.fromEntries([5, 6, 7, 8, 9, 10, 11, 12, 13].map((i) => [i, { halign: "right" }])),
        didParseCell: (h) => { if (h.section === "body" && body[h.row.index]?.total) { h.cell.styles.fontStyle = "bold"; h.cell.styles.fillColor = [240, 240, 240]; } },
        margin: { left: 30, right: 30 },
      });
      doc.save(`${fileBase}.pdf`);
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
            <DialogTitle>Customer Ledger · {customerName}</DialogTitle>
          </DialogHeader>
          {error ? <p className="text-sm text-destructive">{error}</p> : !data ? (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading ledger…</p>
          ) : data.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No purchases recorded for this customer.</p>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Select value={fy} onValueChange={setFy}>
                  <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All financial years</SelectItem>
                    {years.map((y) => <SelectItem key={y} value={y}>FY {y}</SelectItem>)}
                  </SelectContent>
                </Select>
                <div className="ml-auto flex gap-2">
                  <Button variant="outline" size="sm" disabled={!!busy} onClick={downloadXlsx}>
                    {busy === "xlsx" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" />} Excel
                  </Button>
                  <Button variant="outline" size="sm" disabled={!!busy} onClick={downloadPdf}>
                    {busy === "pdf" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />} PDF
                  </Button>
                </div>
              </div>

              <SumsBlock label={fy === "all" ? "Grand total" : `FY ${fy} total`} s={grand} strong />

              {groups.map((g) => (
                <div key={g.fy} className="rounded-md border">
                  <div className="border-b bg-muted/50 px-3 py-1.5 text-xs font-medium">FY {g.fy} · {g.rows.length} item{g.rows.length === 1 ? "" : "s"}</div>
                  <ul className="divide-y text-xs">
                    {g.rows.map((r) => (
                      <li key={r.id} className="space-y-0.5 px-3 py-2">
                        <div className="flex justify-between gap-3">
                          <span className="min-w-0">
                            <span className="text-muted-foreground">{fmtDate(r.date)}</span>
                            {r.invoice_number && <span className="ml-2 font-medium">{r.invoice_number}</span>}
                            <span className="ml-2 break-words">{r.item}{r.qty > 1 ? ` × ${r.qty}` : ""}</span>
                          </span>
                          <span className="shrink-0 font-medium tabular-nums">₹{inr(r.total)}</span>
                        </div>
                        <div className="flex flex-wrap gap-x-3 text-muted-foreground tabular-nums">
                          {r.serial_number && <span>SN {r.serial_number}</span>}
                          {r.hsn && <span>HSN {r.hsn}</span>}
                          <span>Taxable ₹{inr(r.taxable)}</span>
                          {r.gst > 0 && <span>GST {r.gst_rate}%: {r.igst ? `IGST ₹${inr(r.igst)}` : `CGST ₹${inr(r.cgst)} + SGST ₹${inr(r.sgst)}`}</span>}
                          <span>Received ₹{inr(r.paid)}</span>
                          {r.due > 0.5 && <span className="text-destructive">Due ₹{inr(r.due)}</span>}
                          {r.billed_by && <span>{r.billed_by}</span>}
                        </div>
                      </li>
                    ))}
                  </ul>
                  {groups.length > 1 && <div className="border-t bg-muted/30 px-3 py-1.5"><SumsBlock label={`FY ${g.fy} total`} s={g.sums} /></div>}
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function SumsBlock({ label, s, strong }: { label: string; s: Sums; strong?: boolean }) {
  const items: [string, number][] = [["Taxable", s.taxable], ["CGST", s.cgst], ["SGST", s.sgst], ["IGST", s.igst], ["Total GST", s.gst], ["Total", s.total], ["Received", s.paid], ["Due", s.due]];
  return (
    <div className={cn("text-xs", strong && "rounded-md border bg-muted/30 px-3 py-2")}>
      <div className="mb-1 font-medium">{label}</div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 sm:grid-cols-4">
        {items.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-2 tabular-nums">
            <span className="text-muted-foreground">{k}</span>
            <span className={cn(k === "Due" && v > 0.5 && "text-destructive", k === "Total" && "font-medium")}>₹{inr(v)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
