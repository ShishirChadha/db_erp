"use client";

import { useState, useEffect, useCallback, useMemo, useRef, Suspense } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useIsDesktopViewport } from "@/lib/useIsDesktopViewport";
import { useResizablePaneWidth } from "@/lib/useResizablePaneWidth";
import { useUrlState } from "@/lib/useUrlState";
import { useListPageSize } from "@/lib/useListPageSize";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Plus, Trash2, ArrowLeft, ArrowRightLeft } from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";
import DeleteInvoiceDialog from "@/components/DeleteInvoiceDialog";
import MoveInvoiceDialog from "@/components/MoveInvoiceDialog";
import { useRole } from "@/lib/auth/useRole";
import RequirePageAccess from "@/components/RequirePageAccess";
import { withRetry } from "@/lib/db-retry";
import { Pagination } from "@/components/Pagination";
import { StatusBadge } from "@/components/StatusBadge";
import { INVOICE_STATUS_TONES, toneFor } from "@/lib/status-styles";
import { cn } from "@/lib/utils";
import { ViewInvoicePage } from "./[id]/page";

// Left-pane list block -- customer, invoice number, invoice date, and a status
// badge, matching an email-client / Zoho-Invoices-style list row.
function InvoiceListItem({ inv, active, onOpen }: { inv: any; active: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "w-full text-left px-3 py-2.5 border-b border-border flex items-start gap-2.5 transition-colors",
        active ? "bg-primary/10" : "hover:bg-muted",
        inv.is_deleted && "opacity-50"
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-medium text-sm text-foreground truncate">{inv.customer_name || "—"}</span>
          <span className="text-sm font-medium tabular-nums whitespace-nowrap text-foreground">{inv.invoice_type === "credit_note" ? "−" : ""}₹{inv.grand_total?.toFixed(2)}</span>
        </div>
        <div className="flex items-baseline justify-between gap-2 mt-0.5">
          <p className="text-xs text-muted-foreground truncate">
            {inv.invoice_number}
            {inv.invoice_type === "credit_note" && (
              <Badge variant="outline" className="ml-1.5 text-[10px] border-warning/50 text-warning">Credit note</Badge>
            )}
            {inv.source === "imported_zoho" && (
              <Badge variant="outline" className="ml-1.5 text-[10px]">Imported</Badge>
            )}
          </p>
          <span className="text-xs text-muted-foreground whitespace-nowrap">
            {inv.invoice_date ? format(new Date(inv.invoice_date), "dd/MM/yyyy") : "—"}
          </span>
        </div>
        <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
          <StatusBadge tone={toneFor(INVOICE_STATUS_TONES, inv.status)}>{inv.status.replace("_", " ")}</StatusBadge>
          {inv.is_deleted && <StatusBadge tone="danger">Deleted</StatusBadge>}
        </div>
      </div>
    </button>
  );
}

// Right-pane detail view -- the full invoice document (parties, line items,
// totals, notes/terms/bank, and its own Preview/Download/Email/Print/Edit
// toolbar) embedded inline via its own `embedded` mode instead of behind a
// link-out. Delete lives here rather than in that toolbar since it's a list-
// page-level action (soft-delete dialog owned by this page, not the document
// view). `key={inv.id}` forces a clean remount per selection. Move (owner) re-bills
// the invoice to another customer / set of sales -- see components/MoveInvoiceDialog.tsx.
function InvoiceDetailPane({ inv, onDelete, onBack, onChanged }: {
  inv: any;
  onDelete: (inv: any) => void;
  onBack: () => void;
  onChanged: () => void;
}) {
  const { isOwner } = useRole();
  const [moveOpen, setMoveOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const canMove = isOwner && !inv.is_deleted && inv.invoice_type !== "credit_note";
  return (
    <div className={cn("flex flex-col h-full", inv.is_deleted && "opacity-60")}>
      <div className="flex items-center justify-between gap-2 p-4 pb-0">
        <button type="button" onClick={onBack} className="md:hidden inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" /> Back to list
        </button>
        {canMove && (
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => setMoveOpen(true)}>
            <ArrowRightLeft className="mr-1.5 h-4 w-4" /> Move
          </Button>
        )}
        {!inv.is_deleted && (
          <Button variant="outline" size="sm" className={canMove ? "" : "ml-auto"} onClick={() => onDelete(inv)}>
            <Trash2 className="mr-1.5 h-4 w-4 text-destructive" /> Delete
          </Button>
        )}
        {inv.is_deleted && (
          <span className="ml-auto text-sm text-muted-foreground">
            Deleted{inv.deleted_remarks ? ` -- ${inv.deleted_remarks}` : ""}
          </span>
        )}
      </div>
      <div className="flex-1 overflow-y-auto p-4 pt-2">
        <ViewInvoicePage key={`${inv.id}-${version}`} invoiceId={inv.id} embedded />
      </div>
      {canMove && (
        <MoveInvoiceDialog
          invoiceId={inv.id}
          open={moveOpen}
          onOpenChange={setMoveOpen}
          onMoved={() => { setVersion((v) => v + 1); onChanged(); }}
        />
      )}
    </div>
  );
}

function InvoicesPage() {
  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  // searchInput updates on every keystroke; searchTerm catches up 300ms after
  // typing stops and is what actually drives fetchInvoices -- same debounce
  // pattern as StockView/Sales Ledger/Purchase Orders.
  // Filters/search/page are URL-synced via useUrlState (lib/useUrlState.ts) so
  // browser Back undoes one filter change at a time, same fix as Sales Ledger.
  const [searchInput, setSearchInput] = useState("");
  const [searchTerm, setSearchTermUrl] = useUrlState("q", "", { debounceMs: 300 });
  const setSearchTerm = useCallback((v: string) => setSearchTermUrl(v, "push"), [setSearchTermUrl]);
  useEffect(() => {
    setSearchTermUrl(searchInput, "replace");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);
  useEffect(() => { setSearchInput(searchTerm); }, [searchTerm]);
  const [statusFilter, setStatusFilterUrl] = useUrlState("status", "all");
  const [typeFilter, setTypeFilterUrl] = useUrlState("type", "all");
  const setTypeFilter = useCallback((v: string) => setTypeFilterUrl(v, "push"), [setTypeFilterUrl]);
  const setStatusFilter = useCallback((v: string) => setStatusFilterUrl(v, "push"), [setStatusFilterUrl]);
  const [dateFrom, setDateFromUrl] = useUrlState("date_from", "");
  const setDateFrom = useCallback((v: string) => setDateFromUrl(v, "push"), [setDateFromUrl]);
  const [dateTo, setDateToUrl] = useUrlState("date_to", "");
  const setDateTo = useCallback((v: string) => setDateToUrl(v, "push"), [setDateToUrl]);
  const [showDeletedStr, setShowDeletedUrl] = useUrlState("deleted", "");
  const showDeleted = showDeletedStr === "1";
  const setShowDeleted = useCallback((v: boolean) => setShowDeletedUrl(v ? "1" : "", "push"), [setShowDeletedUrl]);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [invoiceToDelete, setInvoiceToDelete] = useState<any>(null);
  const router = useRouter();
  const supabase = createClient();
  const [pageStr, setPageUrl] = useUrlState("page", "1");
  const page = Number(pageStr) || 1;
  const setPage = useCallback((n: number) => setPageUrl(String(n), "push"), [setPageUrl]);
  const [total, setTotal] = useState(0);
  const PAGE_SIZE = useListPageSize();
  // Which invoice is open in the right-hand detail pane.
  const [activeInvoiceId, setActiveInvoiceId] = useState<string | null>(null);
  const isDesktop = useIsDesktopViewport();
  const { width: listPaneWidth, handleMouseDown: handlePaneResize } = useResizablePaneWidth("invoices-list-pane-width");

  const fetchInvoices = useCallback(async () => {
    setLoading(true);
    let query = supabase.from("invoices").select("*", { count: "exact" });

    // Filter deleted invoices based on toggle
    if (!showDeleted) {
      query = query.eq("is_deleted", false);
    }

    if (searchTerm) {
      // Commas/parens would otherwise break postgrest's or() filter-string syntax below.
      const safe = searchTerm.replace(/[(),]/g, " ").trim();
      const orParts = [`invoice_number.ilike.%${safe}%`, `customer_name.ilike.%${safe}%`];
      const amount = Number(safe);
      if (safe !== "" && !Number.isNaN(amount)) {
        // Whole-rupee match (ignores paise) -- lets "15000" find a 15000.50 total.
        orParts.push(`and(grand_total.gte.${amount},grand_total.lt.${amount + 1})`);
      }
      const { data: itemMatches } = await withRetry(() =>
        supabase.from("invoice_items").select("invoice_id").ilike("description", `%${safe}%`)
      );
      const descIds = [...new Set((itemMatches || []).map((r: any) => r.invoice_id))];
      if (descIds.length > 0) orParts.push(`id.in.(${descIds.join(",")})`);
      query = query.or(orParts.join(","));
    }
    if (statusFilter && statusFilter !== "all") {
      query = query.eq("status", statusFilter);
    }
    if (typeFilter === "credit_note") query = query.eq("invoice_type", "credit_note");
    else if (typeFilter === "sales") query = query.neq("invoice_type", "credit_note");
    if (dateFrom) query = query.gte("invoice_date", dateFrom);
    if (dateTo) query = query.lte("invoice_date", dateTo);

    query = query.order("invoice_date", { ascending: false, nullsFirst: false });
    query = query.order("created_at", { ascending: false });
    query = query.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);

    const { data, error, count } = await withRetry(() => query);
    if (error) { console.error(error); toast.error("Unable to load invoices -- check your connection and try again."); }
    else {
      const rows = data || [];
      setInvoices(rows);
      setTotal(count || 0);
      // Auto-open the first row on load/refetch -- but only when nothing is
      // selected yet, or the previously active invoice fell off this page/filter,
      // so re-fetching after an edit doesn't yank focus away from what's open.
      setActiveInvoiceId((prev) => (prev && rows.some((r: any) => r.id === prev)) ? prev : (isDesktop ? (rows[0]?.id ?? null) : null));
    }
    setLoading(false);
  }, [searchTerm, statusFilter, typeFilter, dateFrom, dateTo, showDeleted, page, PAGE_SIZE, supabase]);

  // Any filter change invalidates the current page's meaning -- reset to page 1,
  // silently (via `replace`) so the reset never becomes its own Back-undoable
  // step. Guarded by a ref so a freshly loaded/refreshed filtered URL with
  // page>1 doesn't get page stomped on mount.
  const filterKey = JSON.stringify([searchTerm, statusFilter, typeFilter, dateFrom, dateTo, showDeleted]);
  const prevFilterKeyRef = useRef(filterKey);
  useEffect(() => {
    if (filterKey !== prevFilterKeyRef.current) {
      prevFilterKeyRef.current = filterKey;
      setPageUrl("1", "replace");
    }
  }, [filterKey, setPageUrl]);

  useEffect(() => {
    fetchInvoices();
  }, [fetchInvoices]);

  const handleSoftDelete = async (remarks: string) => {
    if (!invoiceToDelete) return;
    const { error } = await supabase
      .from("invoices")
      .update({
        is_deleted: true,
        deleted_remarks: remarks,
        deleted_at: new Date().toISOString(),
      })
      .eq("id", invoiceToDelete.id);
    if (error) {
      console.error(error);
      toast.error("Failed to delete invoice");
    } else {
      toast.success("Invoice moved to trash");
      fetchInvoices();
    }
    setInvoiceToDelete(null);
  };

  const activeInvoice = useMemo(() => invoices.find(i => i.id === activeInvoiceId) ?? null, [invoices, activeInvoiceId]);

  return (
    <div className="p-4 flex flex-col h-full">
      <div className="flex justify-between items-center mb-4">
        <h1 className="text-2xl font-bold">Invoices</h1>
        <div className="space-x-2">
          <Button variant="outline" onClick={() => router.push("/dashboard/invoices/import")}>
            Import Historical Invoice
          </Button>
          <Button variant="outline" onClick={() => router.push("/dashboard/invoices/credit-note/new")}>
            New Credit Note
          </Button>
          <Button onClick={() => router.push("/dashboard/invoices/new")}>
            <Plus className="mr-2 h-4 w-4" /> New Invoice
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-2 items-center mb-4">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-auto">
            <SelectValue placeholder="All Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="draft">Draft</SelectItem>
            <SelectItem value="pending_approval">Pending Approval</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="sent">Sent</SelectItem>
            <SelectItem value="paid">Paid</SelectItem>
            <SelectItem value="overdue">Overdue</SelectItem>
            <SelectItem value="void">Void</SelectItem>
          </SelectContent>
        </Select>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="w-auto"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Invoices &amp; credit notes</SelectItem>
            <SelectItem value="sales">Invoices only</SelectItem>
            <SelectItem value="credit_note">Credit notes only</SelectItem>
          </SelectContent>
        </Select>
        <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="w-auto" title="From date" />
        <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="w-auto" title="To date" />
        <Input
          placeholder="Search client, invoice #, item, or amount..."
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          className="w-64"
        />
        <div className="flex items-center space-x-2">
          <Checkbox id="showDeleted" checked={showDeleted} onCheckedChange={(v) => setShowDeleted(!!v)} />
          <Label htmlFor="showDeleted">Show deleted records</Label>
        </div>
        {(statusFilter !== "all" || typeFilter !== "all" || dateFrom || dateTo || searchInput) && (
          <button
            onClick={() => { setStatusFilter("all"); setTypeFilter("all"); setDateFrom(""); setDateTo(""); setSearchInput(""); setSearchTerm(""); }}
            className="text-sm text-muted-foreground underline self-center"
          >
            Clear filters
          </button>
        )}
      </div>

      {loading && invoices.length === 0 ? (
        <div>Loading...</div>
      ) : (
        <div className={cn(
          "flex-1 min-h-[1100px] md:min-h-[500px] lg:min-h-[320px] border rounded overflow-visible lg:overflow-hidden flex",
          loading && "opacity-60"
        )}>
          {/* List pane -- hidden on mobile once an invoice is open, matching an
              email client's drill-in navigation; always visible at md+. */}
          <div
            className={cn("w-full md:flex-shrink-0 border-r border-border flex flex-col", activeInvoice && "hidden md:flex")}
            style={isDesktop ? { width: listPaneWidth } : undefined}
          >
            <div className="flex-1 overflow-visible lg:overflow-y-auto">
              {invoices.map((inv) => (
                <InvoiceListItem
                  key={inv.id}
                  inv={inv}
                  active={inv.id === activeInvoiceId}
                  onOpen={() => setActiveInvoiceId(inv.id)}
                />
              ))}
              {invoices.length === 0 && (
                <p className="p-4 text-center text-sm text-muted-foreground">No invoices found.</p>
              )}
            </div>
            <div className="border-t border-border p-2">
              <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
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
          <div className={cn("flex-1 min-w-0", !activeInvoice && "hidden md:flex md:items-center md:justify-center")}>
            {activeInvoice ? (
              <InvoiceDetailPane
                inv={activeInvoice}
                onDelete={(inv) => { setInvoiceToDelete(inv); setDeleteDialogOpen(true); }}
                onBack={() => setActiveInvoiceId(null)}
                onChanged={fetchInvoices}
              />
            ) : (
              <p className="text-sm text-muted-foreground">Select an invoice to view details.</p>
            )}
          </div>
        </div>
      )}

      <DeleteInvoiceDialog
        invoice={invoiceToDelete}
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        onConfirm={handleSoftDelete}
      />
    </div>
  );
}

export default function InvoicesPageGuarded() {
  return (
    <RequirePageAccess pageKey="invoices">
      <Suspense>
        <InvoicesPage />
      </Suspense>
    </RequirePageAccess>
  );
}
