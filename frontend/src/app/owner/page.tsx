"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Ban,
  BellRing,
  Check,
  ChevronRight,
  CircleAlert,
  Landmark,
  Package,
  Wallet,
} from "lucide-react";
import toast from "react-hot-toast";
import { api } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";
import { businessWeekday, greeting, isNight } from "@/lib/venueTime";
import { formatNGN, timeAgo } from "@/lib/utils";
import { useVenueChannel } from "@/lib/venueChannel";
import { groupOpenByTable, runningFor, walkOrder, type LiveOrder } from "@/lib/tableLive";

interface Tonight {
  today_revenue: number;
  total_orders: number;
  tables_served: number;
  avg_order_value: number;
  top_items: { name: string; item_type: string; qty: number; revenue: number }[];
}

interface Shift {
  voids: unknown[];
  voided_value: number;
  unverified_count: number;
  unverified_value: number;
}

interface StockAlert {
  item_id: string;
  name: string;
  stock_quantity: number;
  is_out: boolean;
}

interface GuestCall {
  id: string;
  table_id: string | null;
  type: string;
  status: string;
  created_at: string;
}

/** Everything the page reads. A missing key has not loaded, which is not the
 *  same as nothing being wrong. */
interface Data {
  tonight?: Tonight;
  shift?: Shift;
  stock?: StockAlert[];
  orders?: LiveOrder[];
  calls?: GuestCall[];
  tables?: { id: string; label: string }[];
}

const SOURCES: Record<keyof Data, string> = {
  tonight: "/analytics/tonight",
  shift: "/analytics/shift-report",
  stock: "/analytics/inventory",
  orders: "/orders",
  calls: "/alerts",
  tables: "/tables",
};
const ALL = Object.keys(SOURCES) as (keyof Data)[];
const MONEY: (keyof Data)[] = ["orders", "tonight", "shift", "stock"];

const CALL_WORDS: Record<string, string> = {
  order_more: "wants to order more",
  need_help: "needs help",
  urgent: "needs somebody urgently",
  request_payment: "wants to pay",
  call_attendant: "is calling for staff",
};

/** "Heineken, Star and 3 more" */
function listNames(names: string[]): string {
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function Notice({
  icon: Icon,
  title,
  detail,
  href,
  action,
}: {
  icon: React.ElementType;
  title: string;
  detail: string;
  href?: string;
  action?: React.ReactNode;
}) {
  const body = (
    <>
      <Icon size={20} className="text-amber flex-shrink-0" aria-hidden />
      <span className="flex-1 min-w-0">
        <span className="block font-semibold text-text">{title}</span>
        <span className="block text-sm text-text-soft mt-0.5">{detail}</span>
      </span>
      {action ?? <ChevronRight size={18} className="text-muted flex-shrink-0" aria-hidden />}
    </>
  );
  const row = "flex items-center gap-4 px-5 py-4";
  return (
    <li>
      {href ? (
        <Link href={href} className={`${row} hover:bg-bg-hover/50 transition-colors`}>
          {body}
        </Link>
      ) : (
        <div className={row}>{body}</div>
      )}
    </li>
  );
}

export default function OwnerOverviewPage() {
  const { user } = useAuthStore();
  const [data, setData] = useState<Data>({});
  const [failed, setFailed] = useState<Set<keyof Data>>(new Set());
  const [venueName, setVenueName] = useState("");
  const [busyCall, setBusyCall] = useState<string | null>(null);
  const [allCalls, setAllCalls] = useState(false);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback((keys: (keyof Data)[]) => {
    for (const key of keys) {
      api
        .get(SOURCES[key])
        .then((r) => {
          setData((d) => ({ ...d, [key]: r.data }));
          setFailed((f) => {
            if (!f.has(key)) return f;
            const next = new Set(f);
            next.delete(key);
            return next;
          });
        })
        .catch(() => setFailed((f) => new Set(f).add(key)));
    }
  }, []);

  useEffect(() => {
    load(ALL);
    api
      .get("/venues/me")
      .then((r) => setVenueName(r.data?.name ?? ""))
      .catch(() => {});
    return () => {
      if (pending.current) clearTimeout(pending.current);
    };
  }, [load]);

  useVenueChannel(user?.venue_id, {
    // One round sets off a burst of events. Wait for it to settle rather than
    // asking the server for everything on each.
    onOrders: () => {
      if (pending.current) clearTimeout(pending.current);
      pending.current = setTimeout(() => load(MONEY), 1000);
    },
    onAlerts: () => load(["calls"]),
  });

  async function finishCall(id: string) {
    setBusyCall(id);
    try {
      await api.patch(`/alerts/${id}/resolve`);
      setData((d) => ({ ...d, calls: d.calls?.filter((c) => c.id !== id) }));
    } catch {
      toast.error("Could not mark that call as done. Try again.");
    } finally {
      setBusyCall(null);
    }
  }

  const { tonight, shift, stock, orders } = data;
  const open = orders ? walkOrder(Object.values(groupOpenByTable(orders))) : [];
  const owed = open.reduce((sum, t) => sum + t.owed, 0);
  const waiting = open.filter((t) => t.needsPaying);
  const calls = (data.calls ?? []).filter((c) => c.status === "pending");
  const shownCalls = allCalls ? calls : calls.slice(0, 3);
  const tableName = (id: string | null) =>
    data.tables?.find((t) => t.id === id)?.label ?? "A table";

  const checks: (keyof Data)[] = ["orders", "calls", "shift", "stock"];
  const checking = checks.some((k) => !data[k] && !failed.has(k));
  const unchecked = checks.some((k) => failed.has(k));
  const nothing =
    waiting.length === 0 &&
    calls.length === 0 &&
    !shift?.unverified_count &&
    !shift?.voids.length &&
    !stock?.length;

  const firstName = user?.full_name?.split(" ")[0] ?? "";

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-bold text-text">
          {firstName ? `${greeting()}, ${firstName}` : greeting()}
        </h1>
        <p className="mt-1 text-text-soft">
          {businessWeekday()}
          {isNight() ? " night" : ""}
          {venueName && ` at ${venueName}`}
        </p>
      </div>

      {/* ── Money ── */}
      <section
        aria-label="Takings"
        className="card flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between"
      >
        <div>
          <p className="text-sm text-text-soft">Taken tonight</p>
          <p className="font-display text-4xl sm:text-5xl font-bold text-teal mt-1">
            {tonight ? formatNGN(tonight.today_revenue) : failed.has("tonight") ? "Not available" : "…"}
          </p>
          {orders && (
            <p className="mt-3 text-text-soft">
              {open.length > 0 ? (
                <>
                  <span className="font-semibold text-amber">{formatNGN(owed)}</span> still to come
                  from {count(open.length, "open table")}
                </>
              ) : (
                "No open tables"
              )}
            </p>
          )}
        </div>
        {tonight && (
          <dl className="grid grid-cols-3 gap-4 sm:gap-10">
            {[
              ["Orders", tonight.total_orders.toLocaleString()],
              ["Tables paid", tonight.tables_served.toLocaleString()],
              ["Average order", formatNGN(Math.round(tonight.avg_order_value))],
            ].map(([label, value]) => (
              <div key={label} className="flex flex-col-reverse justify-end">
                <dt className="text-sm text-text-soft">{label}</dt>
                <dd className="text-lg sm:text-2xl font-bold text-text">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {/* ── Needs you ── */}
      <section aria-labelledby="needs-you">
        <h2 id="needs-you" className="font-display text-xl font-bold text-text mb-3">
          Needs you
        </h2>
        <ul className="card !p-0 divide-y divide-border overflow-hidden">
          {shownCalls.map((c) => (
            <Notice
              key={c.id}
              icon={BellRing}
              title={`${tableName(c.table_id)} ${CALL_WORDS[c.type] ?? "is calling for staff"}`}
              detail={`Not answered, ${timeAgo(c.created_at)}`}
              action={
                <button
                  onClick={() => finishCall(c.id)}
                  disabled={busyCall !== null}
                  className="btn-outline text-sm !px-4 !py-2.5 flex-shrink-0"
                >
                  {busyCall === c.id ? "Saving…" : "Mark done"}
                </button>
              }
            />
          ))}
          {calls.length > shownCalls.length && (
            <li>
              <button
                onClick={() => setAllCalls(true)}
                className="w-full px-5 py-3.5 text-left text-sm font-semibold text-teal"
              >
                Show {count(calls.length - shownCalls.length, "more call")}
              </button>
            </li>
          )}
          {waiting.length > 0 && (
            <Notice
              icon={Wallet}
              title={`${count(waiting.length, "table")} served but not paid`}
              detail={`${listNames(waiting.map((t) => t.label ?? "No name"))}. ${formatNGN(
                waiting.reduce((s, t) => s + t.owed, 0),
              )} to collect`}
              href="/owner/orders"
            />
          )}
          {!!shift?.unverified_count && (
            <Notice
              icon={Landmark}
              title={`${count(shift.unverified_count, "transfer")} to check with your bank`}
              detail={`${formatNGN(shift.unverified_value)} typed in by staff tonight`}
              href="/owner/tonight"
            />
          )}
          {!!shift?.voids.length && (
            <Notice
              icon={Ban}
              title={`${count(shift.voids.length, "item")} cancelled tonight`}
              detail={`${formatNGN(shift.voided_value)} taken off bills. See who and when`}
              href="/owner/tonight"
            />
          )}
          {!!stock?.length && (
            <Notice
              icon={Package}
              title={`${count(stock.length, "item")} running low or out`}
              detail={listNames(
                stock.map((s) => (s.is_out ? `${s.name} (out)` : `${s.name} (${s.stock_quantity} left)`)),
              )}
              href="/owner/stock"
            />
          )}
          {unchecked && (
            <Notice
              icon={CircleAlert}
              title="Some of this could not be loaded"
              detail="There may be more that needs you."
              action={
                <button
                  onClick={() => load([...failed])}
                  className="btn-outline text-sm !px-4 !py-2.5 flex-shrink-0"
                >
                  Try again
                </button>
              }
            />
          )}
          {nothing && !unchecked && (
            <li className="flex items-center gap-4 px-5 py-4 text-text-soft">
              {checking ? (
                "Checking…"
              ) : (
                <>
                  <Check size={20} className="text-teal flex-shrink-0" aria-hidden />
                  Nothing right now. Unpaid tables, guest calls, transfers and low stock show up here.
                </>
              )}
            </li>
          )}
        </ul>
      </section>

      <div className="grid gap-8 lg:grid-cols-2 items-start">
        {/* ── Open tables ── */}
        <section aria-labelledby="open-tables" className="min-w-0">
          <h2 id="open-tables" className="font-display text-xl font-bold text-text mb-3">
            Open tables
          </h2>
          <div className="card !p-0 overflow-hidden">
            {open.length === 0 ? (
              <p className="px-5 py-4 text-text-soft">
                {orders
                  ? "No table owes anything."
                  : failed.has("orders")
                    ? "Could not load the open tables."
                    : "Loading…"}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {open.slice(0, 8).map((t) => (
                  <li key={t.tableId} className="flex items-center justify-between gap-4 px-5 py-3.5">
                    <span className="min-w-0">
                      <span className="block font-semibold text-text truncate">
                        {t.label ?? "No name"}
                      </span>
                      <span className={`block text-sm ${t.needsPaying ? "text-amber" : "text-text-soft"}`}>
                        {t.needsPaying ? "Served, not paid" : "Still being served"}, open{" "}
                        {runningFor(t.since)}
                      </span>
                    </span>
                    <span className="font-bold text-text flex-shrink-0">{formatNGN(t.owed)}</span>
                  </li>
                ))}
              </ul>
            )}
            {open.length > 0 && (
              <Link
                href="/owner/orders"
                className="block px-5 py-3.5 text-sm font-semibold text-teal border-t border-border"
              >
                {open.length > 8 ? `See all ${open.length} on Orders` : "Open the Orders page"}
              </Link>
            )}
          </div>
        </section>

        {/* ── Best sellers ── */}
        <section aria-labelledby="selling" className="min-w-0">
          <h2 id="selling" className="font-display text-xl font-bold text-text mb-3">
            Selling best tonight
          </h2>
          <div className="card !p-0 overflow-hidden">
            {!tonight?.top_items.length ? (
              <p className="px-5 py-4 text-text-soft">
                {tonight
                  ? "Nothing ordered yet tonight."
                  : failed.has("tonight")
                    ? "Could not load tonight's sales."
                    : "Loading…"}
              </p>
            ) : (
              <ol className="divide-y divide-border">
                {tonight.top_items.map((i) => (
                  <li key={`${i.item_type}-${i.name}`} className="flex items-center justify-between gap-4 px-5 py-3.5">
                    <span className="min-w-0">
                      <span className="block font-semibold text-text truncate">{i.name}</span>
                      <span className="block text-sm text-text-soft">{i.qty} ordered</span>
                    </span>
                    <span className="font-bold text-text flex-shrink-0">{formatNGN(i.revenue)}</span>
                  </li>
                ))}
              </ol>
            )}
            <Link
              href="/owner/tonight"
              className="block px-5 py-3.5 text-sm font-semibold text-teal border-t border-border"
            >
              Open tonight&apos;s full report
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
