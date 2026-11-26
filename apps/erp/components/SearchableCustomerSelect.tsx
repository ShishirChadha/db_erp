"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { AsyncCombobox } from "@/components/AsyncCombobox";

interface Customer {
  id: string;
  customer_name: string;
  type?: string | null;
  contact_person?: string | null;
  gst_number: string | null;
  address: string | null;
  shipping_address?: string | null;
  city: string | null;
  state: string | null;
  phone: string | null;
  email: string | null;
  place_of_supply?: string;
}

export function SearchableCustomerSelect({
  value,
  onChange,
  onCustomerData,
}: {
  value: string | null;
  onChange: (customerId: string | null) => void;
  onCustomerData: (customer: Customer | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [searchTerm, setSearchTerm] = useState("");
  const supabase = useMemo(() => createClient(), []);
  // Debounced + ordering-guarded: without this, every keystroke fired its own
  // uncancelled query, and a slower earlier response (e.g. a broader/empty search)
  // could resolve AFTER a later, more specific one and overwrite the correct
  // results with stale ones -- a newly-added customer could appear to "not show up"
  // even though the query that would have found it already ran and returned.
  const latestRequestId = useRef(0);

  // The list above is only the first 20 matches, so the chosen customer is often not in it
  // (e.g. editing an existing sale) -- which left the trigger blank even though the value was
  // set. Resolve the selected customer by id on its own.
  const [selectedName, setSelectedName] = useState<string | null>(null);
  useEffect(() => {
    if (!value) { setSelectedName(null); return; }
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("customers").select("customer_name").eq("id", value).maybeSingle();
      if (!cancelled) setSelectedName((data as { customer_name?: string } | null)?.customer_name ?? null);
    })();
    return () => { cancelled = true; };
  }, [value, supabase]);

  useEffect(() => {
    const requestId = ++latestRequestId.current;
    const timer = setTimeout(async () => {
      let query = supabase
        .from("customers")
        .select("id, customer_name, type, contact_person, gst_number, address, shipping_address, city, state, phone, email")
        .eq("is_deleted", false);

      if (searchTerm) {
        query = query.ilike("customer_name", `%${searchTerm.trim().split(/[\s.,()*%]+/).filter(Boolean).join("%")}%`);
      }

      const { data } = await query.order("customer_name").limit(20);
      // A newer request has since been fired -- this response is stale, discard it.
      if (requestId !== latestRequestId.current) return;
      if (data) {
        // place_of_supply is display-only here (a hint in the picker dropdown) --
        // real GST place-of-supply math happens server-side in classifyGst() off the
        // customer's actual state_code column, not this. Previously derived by
        // splitting the free-text `address` string, which broke the moment a
        // customer's address didn't end in a recognizable place name; `state`/`city`
        // are real columns now, so use those directly instead of guessing.
        const enriched = data.map((c: any) => ({
          ...c,
          place_of_supply: c.state || c.city || "—"
        }));
        setCustomers(enriched);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [searchTerm, supabase]);

  const handleSelect = (customer: Customer) => {
    onChange(customer.id);
    onCustomerData(customer);
    setOpen(false);
  };

  return (
    <AsyncCombobox<Customer>
      open={open}
      onOpenChange={setOpen}
      triggerLabel={value ? (customers.find((c) => c.id === value)?.customer_name ?? selectedName ?? "Loading…") : "Select customer..."}
      popoverWidthClassName="w-[400px]"
      searchPlaceholder="Search customers..."
      searchTerm={searchTerm}
      onSearchTermChange={setSearchTerm}
      items={customers}
      getItemKey={(c) => c.id}
      isSelected={(c) => value === c.id}
      onSelect={handleSelect}
      emptyMessage="No customer found."
      renderItem={(customer) => (
        <div className="flex flex-col">
          <span>{customer.customer_name}</span>
          {customer.type === "Business" && customer.contact_person && (
            <span className="text-xs text-muted-foreground">Contact: {customer.contact_person}</span>
          )}
          {customer.phone && <span className="text-xs text-muted-foreground">Phone: {customer.phone}</span>}
          {customer.gst_number && <span className="text-xs text-muted-foreground">GST: {customer.gst_number}</span>}
          {customer.place_of_supply && <span className="text-xs text-muted-foreground">Place: {customer.place_of_supply}</span>}
        </div>
      )}
    />
  );
}
