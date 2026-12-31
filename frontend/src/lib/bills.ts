/**
 * Orders grouped into the bills they are settled as.
 *
 * The API answers in orders, because each belongs to the phone that placed it.
 * A cashier takes one payment for a bill, which may be several of them.
 */

export interface BillableOrder {
  id: string;
  bill_id?: string;
  status: string;
  table_label: string | null;
  order_source?: string;
  total_amount: number;
  service_charge: number;
  vat_amount: number;
  grand_total: number;
  amount_received?: number;
  items: Array<{ id: string; name: string; quantity: number; price: number; status: string }>;
  created_at: string;
}

/** Added up from the server's figure for each order, never from the items. */
export type Bill<O extends BillableOrder = BillableOrder> = BillableOrder & { orders: O[] };

const add = (values: (number | undefined)[]) =>
  Math.round(values.reduce<number>((s, v) => s + (Number(v) || 0), 0) * 100) / 100;

/** Several orders as if they were one. Oldest first. */
export function combine<O extends BillableOrder>(id: string, orders: O[]): Bill<O> {
  const inOrder = [...orders].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return {
    id,
    orders: inOrder,
    // Ready to pay once everything on it has been served.
    status: inOrder.every((o) => o.status === "fully_served") ? "fully_served" : "open",
    table_label: inOrder[0]?.table_label ?? null,
    total_amount: add(inOrder.map((o) => o.total_amount)),
    service_charge: add(inOrder.map((o) => o.service_charge)),
    vat_amount: add(inOrder.map((o) => o.vat_amount)),
    grand_total: add(inOrder.map((o) => o.grand_total)),
    amount_received: add(inOrder.map((o) => o.amount_received)),
    items: inOrder.flatMap((o) => o.items),
    created_at: inOrder[0]?.created_at ?? "",
  };
}

export function groupBills<O extends BillableOrder>(orders: O[]): Bill<O>[] {
  const byBill = new Map<string, O[]>();
  for (const o of orders) {
    const id = o.bill_id ?? o.id;
    byBill.set(id, [...(byBill.get(id) ?? []), o]);
  }
  return [...byBill].map(([id, rows]) => combine(id, rows));
}
