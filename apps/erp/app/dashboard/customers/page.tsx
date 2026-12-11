"use client";

import { useState, useEffect, useCallback, useMemo, useRef, Suspense } from "react";
import dynamic from "next/dynamic";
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
import { ArrowLeft, Star } from "lucide-react";
import RequirePageAccess from "@/components/RequirePageAccess";
import { StatusBadge } from "@/components/StatusBadge";
import CustomerActivity from "@/components/CustomerActivity";
import CustomerLedgerDialog from "@/components/CustomerLedgerDialog";
import { Pagination } from "@/components/Pagination";
import { withRetry } from "@/lib/db-retry";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

// Modal dialogs only render behind a click (gated by a state flag) -- code-split
// out of the initial bundle rather than shipped unconditionally.
const AddCustomerDialog = dynamic(() => import("@/components/AddCustomerDialog"), { ssr: false });
const BulkAddDialog = dynamic(() => import("@/components/BulkAddDialog"), { ssr: false });
const EditCustomerDialog = dynamic(() => import("@/components/EditCustomerDialog"), { ssr: false });
const DeleteRecordDialog = dynamic(() => import("@/components/DeleteRecordDialog"), { ssr: false });

interface Customer {
  id: string;
  customer_name: string;
  type: string;
  contact_person?: string | null;
  has_gst: boolean;
  gst_number: string;
  address: string;
  shipping_address?: string | null;
  company_name?: string | null;
  work_phone?: string | null;
  pan?: string | null;
  phone: string;
  email: string;
  source: string;
  google_review: boolean;
  social_following: string;
  is_deleted?: boolean;
  deleted_remarks?: string | null;
  // Joined from customer_profiles -- present only when this person has a
  // website login. Readable here because the 2026-10-03 migration added an
  // is_staff() select policy to that table; before it, the join silently
  // returned nothing and a web customer was indistinguishable from a walk-in.
  customer_profiles?: { id: string; created_at: string }[] | null;
}

// One field in the detail pane's label/value grid -- keeps every row's spacing
// and label styling consistent without repeating the wrapper markup (matches
// Sales Ledger's Field helper).
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="py-2.5 border-b border-border grid grid-cols-3 gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="col-span-2">{children}</span>
    </div>
  );
}

// Left-pane list block -- a contact-list row rather than a transaction row (this
// page has no status field): name, phone, and a couple of small badges (type,
// GST-registered) are what's scannable at a glance. Email is left out of the
// compact row (too long) and shown in the detail pane instead.
function CustomerListItem({ customer, active, onOpen }: {
  customer: Customer;
  active: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "w-full text-left px-3 py-2.5 border-b border-border flex items-start gap-2.5 transition-colors",
        active ? "bg-primary/10" : "hover:bg-muted",
        customer.is_deleted && "opacity-50"
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-medium text-sm text-foreground truncate">{customer.customer_name || "—"}</span>
          {customer.google_review && <Star className="size-3.5 text-warning fill-yellow-500 flex-shrink-0" />}
        </div>
        <p className="text-xs text-muted-foreground truncate mt-0.5">{customer.phone || "—"}</p>
        <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
          <StatusBadge tone={customer.type === "Business" ? "info" : "neutral"}>{customer.type || "—"}</StatusBadge>
          {customer.has_gst && <StatusBadge tone="success">GST</StatusBadge>}
          {(customer.customer_profiles?.length ?? 0) > 0 && (
            <StatusBadge tone="purple">Web account</StatusBadge>
          )}
          {customer.is_deleted && <StatusBadge tone="danger">Deleted</StatusBadge>}
        </div>
      </div>
    </button>
  );
}

// Right-pane detail view -- the same fields the old wide table's columns showed
// for one customer, laid out as a single record instead of a table row. Every
// action (Edit/Delete/Restore) is preserved exactly from the table view.
function CustomerDetailPane({ customer, onEdit, onDelete, onRestore, restoring, onBack }: {
  customer: Customer;
  onEdit: () => void;
  onDelete: () => void;
  onRestore: () => void;
  restoring: boolean;
  onBack: () => void;
}) {
  return (
    <div className={cn("flex flex-col h-full", customer.is_deleted && "opacity-60")}>
      <div className="flex items-start justify-between gap-3 p-4 border-b border-border">
        <div className="min-w-0">
          <button type="button" onClick={onBack} className="md:hidden mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground">
            <ArrowLeft className="size-4" /> Back to list
          </button>
          <h2 className="text-lg font-semibold text-foreground truncate">{customer.customer_name || "—"}</h2>
          <div className="flex items-center gap-1.5 mt-1 flex-wrap">
            <StatusBadge tone={customer.type === "Business" ? "info" : "neutral"}>{customer.type || "—"}</StatusBadge>
            {customer.has_gst && <StatusBadge tone="success">GST Registered</StatusBadge>}
            {customer.is_deleted && <StatusBadge tone="danger">Deleted</StatusBadge>}
          </div>
        </div>
        <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
          {customer.is_deleted ? (
            <>
              <Button variant="outline" size="sm" onClick={onEdit}>Edit</Button>
              <Button variant="default" size="sm" onClick={onRestore} loading={restoring}>Restore</Button>
            </>
          ) : (
            <>
              <CustomerLedgerDialog customerId={customer.id} customerName={customer.customer_name || "Customer"} />
              <Button variant="outline" size="sm" onClick={onEdit}>Edit</Button>
              <Button variant="destructive" size="sm" onClick={onDelete}>Delete</Button>
            </>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <div className="mb-3">
          <CustomerActivity customerId={customer.id} />
        </div>
        <Field label="Type">{customer.type || "—"}</Field>
        {customer.type === "Business" && (
          <Field label="Contact Person">{customer.contact_person || "—"}</Field>
        )}
        {customer.company_name && <Field label="Company">{customer.company_name}</Field>}
        <Field label="Mobile">{customer.phone || "—"}</Field>
        {customer.work_phone && <Field label="Work Phone">{customer.work_phone}</Field>}
        <Field label="Email">{customer.email || "—"}</Field>
        <Field label="Billing Address">{customer.address || "—"}</Field>
        <Field label="Shipping Address">{customer.shipping_address || (customer.address ? "Same as billing" : "—")}</Field>
        <Field label="GST">{customer.has_gst ? (customer.gst_number || "Yes") : "No"}</Field>
        {customer.pan && <Field label="PAN">{customer.pan}</Field>}
        <Field label="Source">{customer.source || "—"}</Field>
        <Field label="Website account">
          {customer.customer_profiles?.length
            ? `Yes — registered ${new Date(customer.customer_profiles[0].created_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" })}`
            : "No"}
        </Field>
        <Field label="Social Following">{customer.social_following || "—"}</Field>
        <Field label="Google Review">
          {customer.google_review ? (
            <span className="inline-flex items-center gap-1"><Star className="size-3.5 text-warning fill-yellow-500" /> Yes</span>
          ) : "No"}
        </Field>
        {customer.is_deleted && (
          <Field label="Deleted Remarks">{customer.deleted_remarks || "—"}</Field>
        )}
      </div>
    </div>
  );
}

type SortField = "customer_name" | "type" | "phone" | "email" | "created_at";

function CustomersPage() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [customerToDelete, setCustomerToDelete] = useState<Customer | null>(null);
  // Filters/search/page are URL-synced via useUrlState (lib/useUrlState.ts) so
  // browser Back undoes one filter change at a time, same fix as Sales Ledger.
  const [showDeletedStr, setShowDeletedUrl] = useUrlState("deleted", "");
  const showDeleted = showDeletedStr === "1";
  const setShowDeleted = useCallback((v: boolean) => setShowDeletedUrl(v ? "1" : "", "push"), [setShowDeletedUrl]);
  const [searchTerm, setSearchTermUrl] = useUrlState("q", "", { debounceMs: 300 }); // GLOBAL SEARCH (debounced)
  const setSearchTerm = useCallback((v: string) => setSearchTermUrl(v, "push"), [setSearchTermUrl]);
  const supabase = createClient();

  const [typeFilter, setTypeFilterUrl] = useUrlState("type", "all");
  const setTypeFilter = useCallback((v: string) => setTypeFilterUrl(v, "push"), [setTypeFilterUrl]);
  const [nameFilter, setNameFilterUrl] = useUrlState("name", ""); // debounced
  const setNameFilter = useCallback((v: string) => setNameFilterUrl(v, "push"), [setNameFilterUrl]);
  // "" = everyone, "web" = has a website login, "walkin" = does not.
  const [webFilter, setWebFilterUrl] = useUrlState("web", "");
  const setWebFilter = useCallback((v: "" | "web" | "walkin") => setWebFilterUrl(v, "push"), [setWebFilterUrl]);

  // Both search boxes update their *Input state on every keystroke; the actual
  // fetch-driving state catches up 300ms after typing stops -- same debounce
  // pattern as StockView/Sales Ledger/Repair Jobs/Vendors.
  const [searchInput, setSearchInput] = useState("");
  const [nameFilterInput, setNameFilterInput] = useState("");
  useEffect(() => {
    setSearchTermUrl(searchInput, "replace");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);
  useEffect(() => { setSearchInput(searchTerm); }, [searchTerm]);
  useEffect(() => {
    setNameFilterUrl(nameFilterInput, "replace");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nameFilterInput]);
  useEffect(() => { setNameFilterInput(nameFilter); }, [nameFilter]);
  const [sortField, setSortField] = useState<SortField>("created_at");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [pageStr, setPageUrl] = useUrlState("page", "1");
  const page = Number(pageStr) || 1;
  const setPage = useCallback((n: number) => setPageUrl(String(n), "push"), [setPageUrl]);
  const [total, setTotal] = useState(0);
  const PAGE_SIZE = useListPageSize();
  // Which customer is open in the right-hand detail pane.
  const [activeCustomerId, setActiveCustomerId] = useState<string | null>(null);
  // ?open=<id> (from a link elsewhere, e.g. a GST check) opens that customer straight away.
  const [openId] = useUrlState("open", "");
  const isDesktop = useIsDesktopViewport();
  const { width: listPaneWidth, handleMouseDown: handlePaneResize } = useResizablePaneWidth("customers-list-pane-width");

  const fetchCustomers = useCallback(async () => {
    setLoading(true);
    // Spaces/punctuation match loosely ("Pvt. Ltd." finds "Pvt.  Ltd"), and
    // commas/brackets would otherwise break PostgREST's or() syntax.
    const term = searchTerm.trim().split(/[\s.,()*%]+/).filter(Boolean).join("%");
    const like = `%${term}%`;

    // mode: "all" = every match, "name" = name matches only, "other" = matches
    // on other columns (address, phone...) whose name does NOT match.
    const build = (mode: "all" | "name" | "other") => {
      let q = supabase
        .from("customers")
        .select("*, customer_profiles(id, created_at)", { count: "exact" });
      q = showDeleted ? q.eq("is_deleted", true) : q.eq("is_deleted", false);
      if (term) {
        if (mode === "name") q = q.ilike("customer_name", like);
        else {
          q = q.or(
            ["customer_name", "type", "contact_person", "gst_number", "address", "phone", "email", "source", "social_following"]
              .map((c) => `${c}.ilike.${like}`).join(",")
          );
          if (mode === "other") q = q.not("customer_name", "ilike", like);
        }
      }
      if (typeFilter && typeFilter !== "all") q = q.eq("type", typeFilter);
      if (nameFilter) q = q.ilike("customer_name", `%${nameFilter}%`);
      // An embedded table can be turned into a filter with !inner (has one) or
      // by testing the embedded id for null (has none).
      if (webFilter === "web") q = q.not("customer_profiles", "is", null);
      else if (webFilter === "walkin") q = q.is("customer_profiles", null);
      return q.order(sortField, { ascending: sortOrder === "asc" });
    };

    const start = (page - 1) * PAGE_SIZE;
    const end = page * PAGE_SIZE - 1;
    let query: () => PromiseLike<{ data: Customer[] | null; error: unknown; count: number | null }>;
    if (!term) {
      query = () => build("all").range(start, end);
    } else {
      // A search lists customers whose NAME matches first, then those that
      // only match on address/phone/etc. -- otherwise a common word like
      // "Golden" (also a building name) buries the customer among addresses.
      query = async () => {
        const nameRes = await build("name").range(start, end);
        if (nameRes.error) return nameRes;
        const nameCount = nameRes.count ?? 0;
        const got = nameRes.data?.length ?? 0;
        const otherStart = Math.max(0, start - nameCount);
        const need = PAGE_SIZE - got;
        const otherRes = await build("other").range(otherStart, otherStart + Math.max(need, 1) - 1);
        if (otherRes.error) return otherRes;
        return {
          data: [...(nameRes.data ?? []), ...(need > 0 ? otherRes.data ?? [] : [])] as Customer[],
          error: null,
          count: nameCount + (otherRes.count ?? 0),
        };
      };
    }

    const { data, error, count } = await withRetry(query);
    if (error) {
      console.error(error);
      toast.error("Unable to load customers -- check your connection and try again.");
    } else {
      const rows: Customer[] = data || [];
      setCustomers(rows);
      setTotal(count || 0);
      // Auto-open the first row on load/refetch -- but only when nothing is
      // selected yet, or the previously active customer fell off this
      // page/filter, so re-fetching after an edit doesn't yank focus away
      // from what the user is currently looking at (matches Sales Ledger).
      setActiveCustomerId((prev) => (prev && rows.some((c) => c.id === prev)) ? prev
        : (openId && rows.some((c) => c.id === openId)) ? openId
        : (isDesktop ? (rows[0]?.id ?? null) : null));
    }
    setLoading(false);
  }, [showDeleted, searchTerm, typeFilter, nameFilter, webFilter, sortField, sortOrder, page, PAGE_SIZE, supabase, openId]);

  // Any filter change invalidates the current page's meaning -- reset to page 1.
  // Done during render (React's supported "adjust state while rendering"
  // pattern), not in a separate useEffect keyed on the same filters: doing it
  // as a second effect meant a filter change fired the fetch effect TWICE --
  // once immediately with the new filter but the stale page, then again once
  // the page-reset effect ran and changed `page` -- two requests per filter
  // change, and on a slow connection the first (stale) response could land
  // last and overwrite the correct rows.
  const filterKey = JSON.stringify([showDeleted, searchTerm, typeFilter, nameFilter, webFilter]);
  const prevFilterKeyRef = useRef(filterKey);
  useEffect(() => {
    if (filterKey !== prevFilterKeyRef.current) {
      prevFilterKeyRef.current = filterKey;
      setPageUrl("1", "replace");
    }
  }, [filterKey, setPageUrl]);

  useEffect(() => { fetchCustomers(); }, [fetchCustomers]);

  const handleEditClick = (c: Customer) => { setEditingCustomer(c); setDialogOpen(true); };
  const handleSoftDelete = async (remarks: string) => {
    if (!customerToDelete) return;
    await supabase.from("customers").update({ is_deleted: true, deleted_remarks: remarks, deleted_at: new Date().toISOString() }).eq("id", customerToDelete.id);
    fetchCustomers();
    setCustomerToDelete(null);
  };
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const handleRestore = async (c: Customer) => {
    if (restoringId) return;
    setRestoringId(c.id);
    try {
      await supabase.from("customers").update({ is_deleted: false, deleted_remarks: null, deleted_at: null }).eq("id", c.id);
      fetchCustomers();
    } finally {
      setRestoringId(null);
    }
  };

  const activeCustomer = useMemo(() => customers.find(c => c.id === activeCustomerId) ?? null, [customers, activeCustomerId]);

  return (
    <div className="p-4 flex flex-col h-full">
      <div className="flex flex-wrap justify-between items-center gap-2 mb-2">
        <h1 className="text-xl font-bold">Customers</h1>
        <div className="space-x-2">
          <AddCustomerDialog size="page" onAdd={fetchCustomers} />
          <BulkAddDialog
            tableName="customers"
            onAdd={fetchCustomers}
            transformRow={(row: any) => ({
              customer_name: row.customer_name,
              type: row.type,
              contact_person: row.contact_person,
              has_gst: row.has_gst === "true" || row.has_gst === "TRUE" || row.has_gst === true,
              gst_number: row.gst_number,
              // Bulk rows only carry flat addresses; gst_treatment follows the same
              // seed rule the 2026-10-04 migration used for existing customers.
              address: row.address,
              shipping_address: row.shipping_address || null,
              gst_treatment: String(row.gst_number || "").trim() ? "registered_regular" : "consumer",
              pan: row.pan || null,
              work_phone: row.work_phone || null,
              phone: row.phone,
              email: row.email,
              source: row.source,
              google_review: row.google_review === "true" || row.google_review === "TRUE" || row.google_review === true,
              social_following: row.social_following,
              is_deleted: false,
            })}
          />
        </div>
      </div>

      {/* Filters Bar -- unchanged in behavior */}
      <div className="flex flex-wrap gap-3 items-end mb-2">
        <div className="w-64">
          <Label>Global Search</Label>
          <Input
            placeholder="Name, GST, phone, email..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>

        <div className="w-48">
          <Label>Type</Label>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger><SelectValue placeholder="All types" /></SelectTrigger>
            <SelectContent><SelectItem value="all">All</SelectItem><SelectItem value="Business">Business</SelectItem><SelectItem value="Individual">Individual</SelectItem></SelectContent>
          </Select>
        </div>

        <div className="w-64">
          <Label>Name contains</Label>
          <Input placeholder="Search name" value={nameFilterInput} onChange={(e) => setNameFilterInput(e.target.value)} />
        </div>
        <div>
          <Label>Website account</Label>
          <select
            value={webFilter}
            onChange={(e) => setWebFilter(e.target.value as "" | "web" | "walkin")}
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="">Everyone</option>
            <option value="web">Has a website account</option>
            <option value="walkin">Walk-in only</option>
          </select>
        </div>

        <div className="w-48">
          <Label>Sort by</Label>
          <Select value={sortField} onValueChange={(v) => setSortField(v as SortField)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="created_at">Date Added</SelectItem>
              <SelectItem value="customer_name">Name</SelectItem>
              <SelectItem value="type">Type</SelectItem>
              <SelectItem value="phone">Phone</SelectItem>
              <SelectItem value="email">Email</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <Button variant="outline" onClick={() => setSortOrder(sortOrder === "asc" ? "desc" : "asc")}>
          {sortOrder === "asc" ? "↑ Asc" : "↓ Desc"}
        </Button>

        <div className="flex items-center space-x-2">
          <Checkbox id="showDeleted" checked={showDeleted} onCheckedChange={(v) => setShowDeleted(!!v)} />
          <Label htmlFor="showDeleted">Show deleted records</Label>
        </div>

        <Button variant="secondary" onClick={() => { setSearchInput(""); setSearchTerm(""); setTypeFilter("all"); setNameFilterInput(""); setNameFilter(""); setWebFilter(""); }}>Clear Filters</Button>
      </div>

      {loading ? (
        <div>Loading...</div>
      ) : (
        <div className="flex-1 min-h-[1100px] md:min-h-[500px] lg:min-h-[320px] border rounded overflow-visible lg:overflow-hidden flex">
          {/* List pane -- hidden on mobile once a customer is open, matching an
              email client's drill-in navigation; always visible at md+. */}
          <div
            className={cn("w-full md:flex-shrink-0 border-r border-border flex flex-col", activeCustomer && "hidden md:flex")}
            style={isDesktop ? { width: listPaneWidth } : undefined}
          >
            <div className="flex-1 overflow-visible lg:overflow-y-auto">
              {customers.map((c) => (
                <CustomerListItem
                  key={c.id}
                  customer={c}
                  active={c.id === activeCustomerId}
                  onOpen={() => setActiveCustomerId(c.id)}
                />
              ))}
              {customers.length === 0 && (
                <p className="p-4 text-center text-sm text-muted-foreground">No customers found.</p>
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
          <div className={cn("flex-1 min-w-0", !activeCustomer && "hidden md:flex md:items-center md:justify-center")}>
            {activeCustomer ? (
              <CustomerDetailPane
                customer={activeCustomer}
                onEdit={() => handleEditClick(activeCustomer)}
                onDelete={() => { setCustomerToDelete(activeCustomer); setDeleteDialogOpen(true); }}
                onRestore={() => handleRestore(activeCustomer)}
                restoring={restoringId === activeCustomer.id}
                onBack={() => setActiveCustomerId(null)}
              />
            ) : (
              <p className="text-sm text-muted-foreground">Select a customer to view details.</p>
            )}
          </div>
        </div>
      )}

      {editingCustomer && <EditCustomerDialog size="page" customer={editingCustomer} open={dialogOpen} onOpenChange={setDialogOpen} onUpdate={fetchCustomers} />}
      {customerToDelete && <DeleteRecordDialog title="Delete Customer" identifier={customerToDelete.customer_name} open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen} onConfirm={handleSoftDelete} />}
    </div>
  );
}

export default function CustomersPageGuarded() {
  return (
    <RequirePageAccess pageKey="customers">
      <Suspense>
        <CustomersPage />
      </Suspense>
    </RequirePageAccess>
  );
}
