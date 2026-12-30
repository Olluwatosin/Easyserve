"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatNGN } from "@/lib/utils";
import { NightNote } from "@/components/NightNote";
import { AlertTriangle, DollarSign, ShoppingBag, Table2, TrendingUp, Undo2, UtensilsCrossed, Wallet, Wine, XCircle } from "lucide-react";

interface TonightData {
  today_revenue: number;
  total_orders: number;
  paid_orders: number;
  tables_served: number;
  avg_order_value: number;
  top_items: { name: string; item_type: string; qty: number; revenue: number }[];
}

interface ShiftReport {
  cashiers: {
    cashier_id: string | null;
    cashier_name: string;
    methods: Record<string, { count: number; total: number }>;
    total: number;
    count: number;
  }[];
  voids: {
    at: string;
    by: string;
    item_name: string | null;
    quantity: number | null;
    line_total: number | null;
  }[];
  voided_value: number;
  refunds?: {
    id: string;
    at: string;
    by: string;
    table_label: string | null;
    method: string;
    amount: number;
    reason: string;
  }[];
  refunded_value?: number;
  unverified_transfers: {
    payment_id: string;
    order_id: string;
    at: string;
    by: string;
    table_label: string | null;
    method: string;
    amount: number;
    reference: string | null;
  }[];
  unverified_count: number;
  unverified_value: number;
  grand_total: number;
}

const ITEM_ICON: Record<string, React.ElementType> = {
  drink: Wine,
  food: UtensilsCrossed,
};

export default function TonightPage() {
  const [data, setData] = useState<TonightData | null>(null);
  const [shift, setShift] = useState<ShiftReport | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    api
      .get("/analytics/tonight")
      .then((r) => setData(r.data))
      .catch(() => setError(true));
    api
      .get("/analytics/shift-report")
      .then((r) => setShift(r.data))
      .catch(() => {});
  }, []);

  if (error) {
    return (
      <div className="flex items-center justify-center h-40">
        <p className="text-muted text-sm">Could not load tonight&apos;s summary.</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex items-center justify-center h-40">
        <div
          className="w-7 h-7 border-2 border-teal border-t-transparent rounded-full"
          style={{ animation: "spin-custom 0.7s linear infinite" }}
        />
      </div>
    );
  }

  const maxRev = data.top_items[0]?.revenue ?? 1;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-bold" style={{ color: "var(--text)" }}>
          Tonight
        </h1>
        <p className="text-sm mt-1" style={{ color: "var(--muted)" }}>
          {new Date().toLocaleDateString("en-NG", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
        </p>
      </div>

      <NightNote />

      {/* Revenue hero */}
      <div
        className="rounded-2xl p-7"
        style={{
          background: "linear-gradient(135deg, rgba(0,212,180,0.08) 0%, rgba(0,144,107,0.04) 100%)",
          border: "1px solid rgba(0,212,180,0.18)",
          boxShadow: "0 0 48px rgba(0,212,180,0.06)",
        }}
      >
        <div className="flex items-center gap-2.5 mb-2">
          <TrendingUp size={16} className="text-teal" />
          <span className="text-sm font-medium" style={{ color: "var(--muted)" }}>
            Revenue Today
          </span>
        </div>
        <p
          className="font-display text-5xl font-bold tracking-tight gradient-text"
        >
          {formatNGN(data.today_revenue)}
        </p>
        {data.paid_orders > 0 && (
          <p className="text-sm mt-2" style={{ color: "var(--muted)" }}>
            from {data.paid_orders} paid order{data.paid_orders !== 1 ? "s" : ""}
          </p>
        )}
      </div>

      {/* Stats row */}
      <div className="grid grid-cols-3 gap-4">
        {[
          { label: "Total Orders", value: data.total_orders, icon: ShoppingBag, color: "#00D4B4" },
          { label: "Tables Served", value: data.tables_served, icon: Table2, color: "#FF9500" },
          { label: "Avg Order", value: formatNGN(data.avg_order_value), icon: DollarSign, color: "#00D4B4" },
        ].map(({ label, value, icon: Icon, color }) => (
          <div
            key={label}
            className="rounded-2xl p-4"
            style={{ background: "rgba(15,25,35,0.58)", backdropFilter: "blur(14px)", border: "1px solid rgba(120,160,180,0.16)" }}
          >
            <div
              className="w-8 h-8 rounded-xl flex items-center justify-center mb-3"
              style={{ background: `${color}15` }}
            >
              <Icon size={15} style={{ color }} />
            </div>
            <p className="font-display text-2xl font-bold" style={{ color: "var(--text)" }}>
              {value}
            </p>
            <p className="text-xs mt-0.5" style={{ color: "var(--muted)" }}>
              {label}
            </p>
          </div>
        ))}
      </div>

      {/* Top items */}
      <div>
        <h2 className="font-display text-lg font-semibold mb-4" style={{ color: "var(--text)" }}>
          Top Items
        </h2>
        {data.top_items.length === 0 ? (
          <div
            className="rounded-2xl p-6 text-center"
            style={{ background: "rgba(15,25,35,0.58)", backdropFilter: "blur(14px)", border: "1px solid rgba(120,160,180,0.16)" }}
          >
            <p className="text-sm" style={{ color: "var(--muted)" }}>
              No orders yet today
            </p>
          </div>
        ) : (
          <div
            className="rounded-2xl overflow-hidden"
            style={{ background: "rgba(15,25,35,0.58)", backdropFilter: "blur(14px)", border: "1px solid rgba(120,160,180,0.16)" }}
          >
            {data.top_items.map((item, i) => {
              const Icon = ITEM_ICON[item.item_type] ?? UtensilsCrossed;
              const barWidth = Math.round((item.revenue / maxRev) * 100);
              const accent = item.item_type === "drink" ? "#00D4B4" : "#FF9500";

              return (
                <div
                  key={item.name}
                  className="relative px-5 py-4 overflow-hidden"
                  style={{
                    borderTop: i > 0 ? "1px solid #1E2D42" : "none",
                  }}
                >
                  {/* Bar background */}
                  <div
                    className="absolute inset-y-0 left-0 transition-all"
                    style={{
                      width: `${barWidth}%`,
                      background: `${accent}08`,
                    }}
                  />

                  <div className="relative flex items-center gap-4">
                    <span
                      className="text-sm font-bold w-5 text-center flex-shrink-0 tabular-nums"
                      style={{ color: "var(--muted)" }}
                    >
                      {i + 1}
                    </span>
                    <div
                      className="w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0"
                      style={{ background: `${accent}15` }}
                    >
                      <Icon size={14} style={{ color: accent }} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate" style={{ color: "var(--text)" }}>
                        {item.name}
                      </p>
                      <p className="text-xs" style={{ color: "var(--muted)" }}>
                        {item.qty} sold
                      </p>
                    </div>
                    <p className="text-sm font-bold flex-shrink-0 tabular-nums" style={{ color: accent }}>
                      {formatNGN(item.revenue)}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Shift report — who took what money */}
      {shift && (
        <div>
          <h2 className="font-display text-lg font-semibold mb-4" style={{ color: "var(--text)" }}>
            Shift Report
          </h2>
          {shift.cashiers.length === 0 ? (
            <div
              className="rounded-2xl p-6 text-center"
              style={{ background: "rgba(15,25,35,0.58)", backdropFilter: "blur(14px)", border: "1px solid rgba(120,160,180,0.16)" }}
            >
              <p className="text-sm" style={{ color: "var(--muted)" }}>
                No payments recorded yet tonight
              </p>
            </div>
          ) : (
            <div
              className="rounded-2xl overflow-hidden"
              style={{ background: "rgba(15,25,35,0.58)", backdropFilter: "blur(14px)", border: "1px solid rgba(120,160,180,0.16)" }}
            >
              {shift.cashiers.map((c, i) => (
                <div
                  key={c.cashier_id ?? "online"}
                  className="px-5 py-4"
                  style={{ borderTop: i > 0 ? "1px solid #1E2D42" : "none" }}
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2.5">
                      <Wallet size={15} className="text-teal" />
                      <p className="text-sm font-semibold" style={{ color: "var(--text)" }}>
                        {c.cashier_name}
                      </p>
                    </div>
                    <p className="text-sm font-bold tabular-nums" style={{ color: "var(--teal)" }}>
                      {formatNGN(c.total)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(c.methods).map(([method, m]) => (
                      <span
                        key={method}
                        className="text-xs px-2.5 py-1 rounded-full capitalize"
                        style={{ background: "#1A2535", color: "var(--muted)" }}
                      >
                        {method}: {formatNGN(m.total)} ({m.count})
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Voids — the theft-watch list */}
      {shift && shift.unverified_count > 0 && (
        <div>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-lg font-semibold" style={{ color: "var(--text)" }}>
              Transfers to check
            </h2>
            <span className="text-sm font-semibold" style={{ color: "var(--amber)" }}>
              {formatNGN(shift.unverified_value)}
            </span>
          </div>
          <p className="text-xs mb-3 leading-relaxed" style={{ color: "var(--muted)" }}>
            Nothing confirmed these — a cashier entered them by hand. Match each
            reference against your bank statement before closing the night.
          </p>
          <div
            className="rounded-2xl overflow-hidden"
            style={{ background: "rgba(15,25,35,0.58)", backdropFilter: "blur(14px)", border: "1px solid rgba(255,149,0,0.28)" }}
          >
            {shift.unverified_transfers.map((t, i) => (
              <div
                key={t.payment_id}
                className="px-5 py-3.5 flex items-center gap-3"
                style={{ borderTop: i > 0 ? "1px solid #1E2D42" : "none" }}
              >
                <AlertTriangle size={14} style={{ color: "var(--amber)", flexShrink: 0 }} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm truncate" style={{ color: "var(--text-soft)" }}>
                    {t.table_label ?? "Unknown table"} ·{" "}
                    <span className="font-mono text-xs">{t.reference ?? "no reference"}</span>
                  </p>
                  <p className="text-xs" style={{ color: "var(--muted)" }}>
                    by {t.by} ·{" "}
                    {new Date(t.at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}
                  </p>
                </div>
                <p
                  className="text-sm font-semibold tabular-nums flex-shrink-0"
                  style={{ color: "var(--amber)" }}
                >
                  {formatNGN(t.amount)}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {shift?.refunds && shift.refunds.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-lg font-semibold" style={{ color: "var(--text)" }}>
              Refunds
            </h2>
            <span className="text-sm font-semibold" style={{ color: "#f87171" }}>
              −{formatNGN(shift.refunded_value ?? 0)}
            </span>
          </div>
          <p className="text-xs mb-3 leading-relaxed" style={{ color: "var(--muted)" }}>
            Already taken off Revenue Today, but not off each cashier&apos;s total above.
          </p>
          <div
            className="rounded-2xl overflow-hidden"
            style={{ background: "rgba(15,25,35,0.58)", backdropFilter: "blur(14px)", border: "1px solid rgba(248,113,113,0.2)" }}
          >
            {shift.refunds.map((r, i) => (
              <div
                key={r.id}
                className="px-5 py-3.5 flex items-center gap-3"
                style={{ borderTop: i > 0 ? "1px solid #1E2D42" : "none" }}
              >
                <Undo2 size={14} style={{ color: "#f87171", flexShrink: 0 }} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm truncate" style={{ color: "var(--text-soft)" }}>
                    {r.table_label ?? "No table"} · {r.reason}
                  </p>
                  <p className="text-xs capitalize" style={{ color: "var(--muted)" }}>
                    {r.method} · by {r.by} ·{" "}
                    {new Date(r.at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}
                  </p>
                </div>
                <p className="text-sm font-semibold tabular-nums flex-shrink-0" style={{ color: "#f87171" }}>
                  {formatNGN(r.amount)}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {shift && shift.voids.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-lg font-semibold" style={{ color: "var(--text)" }}>
              Voided Items
            </h2>
            <span className="text-sm font-semibold" style={{ color: "#f87171" }}>
              −{formatNGN(shift.voided_value)}
            </span>
          </div>
          <div
            className="rounded-2xl overflow-hidden"
            style={{ background: "rgba(15,25,35,0.58)", backdropFilter: "blur(14px)", border: "1px solid rgba(248,113,113,0.2)" }}
          >
            {shift.voids.map((v, i) => (
              <div
                key={`${v.at}-${i}`}
                className="px-5 py-3.5 flex items-center gap-3"
                style={{ borderTop: i > 0 ? "1px solid #1E2D42" : "none" }}
              >
                <XCircle size={14} style={{ color: "#f87171", flexShrink: 0 }} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm truncate" style={{ color: "var(--text-soft)" }}>
                    {v.quantity}× {v.item_name}
                  </p>
                  <p className="text-xs" style={{ color: "var(--muted)" }}>
                    by {v.by} · {new Date(v.at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}
                  </p>
                </div>
                <p className="text-sm font-semibold tabular-nums flex-shrink-0" style={{ color: "#f87171" }}>
                  {v.line_total != null ? formatNGN(v.line_total) : "—"}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
