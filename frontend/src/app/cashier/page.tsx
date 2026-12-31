"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";
import AuthGuard from "@/components/AuthGuard";
import ExpiredPasses from "@/components/ExpiredPasses";
import { formatNGN, formatTime, timeAgo } from "@/lib/utils";
import { combine, groupBills, type BillableOrder } from "@/lib/bills";
import { useVenueChannel } from "@/lib/venueChannel";
import { needsPayment } from "@/lib/orderStatus";
import { amountDue } from "@/lib/tableLive";
import {
  ChevronLeft,
  CreditCard,
  Banknote,
  Building2,
  Smartphone,
  LogOut,
  CheckCircle,
} from "lucide-react";
import toast from "react-hot-toast";
import { useRouter } from "next/navigation";

type Order = BillableOrder;

/** What the guest is paying for. Voided lines stay on the order for the audit
 *  trail, but they are off the bill. */
const billedItems = (o: Order) => o.items.filter((i) => i.status !== "cancelled");

type PayMethod = "cash" | "card" | "transfer" | "mobile_wallet";

// Methods where the cashier is asserting money landed somewhere they cannot
// see. Card and POS leave their own terminal receipt; these do not.
const NEEDS_REFERENCE: PayMethod[] = ["transfer", "mobile_wallet"];

const METHODS: {
  id: PayMethod;
  label: string;
  icon: React.ElementType;
  color: string;
}[] = [
  { id: "cash",          label: "Cash",     icon: Banknote,    color: "#00D4B4" },
  { id: "card",          label: "Card",     icon: CreditCard,  color: "#818CF8" },
  { id: "transfer",      label: "Transfer", icon: Building2,   color: "#38BDF8" },
  { id: "mobile_wallet", label: "Mobile",   icon: Smartphone,  color: "#FF9500" },
];

function CashierContent() {
  const { user, logout } = useAuthStore();
  const [orders, setOrders] = useState<Order[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Orders on the open bill that this payment is not for.
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const [method, setMethod] = useState<PayMethod>("cash");
  // Which bill, at which amount, the cashier ticked "cash received" for.
  const [cashTickedFor, setCashTickedFor] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [processing, setProcessing] = useState(false);
  const [done, setDone] = useState(false);
  const router = useRouter();
  // Read by callbacks that outlive a render: the live channel and Back button.
  const openBill = useRef<string | null>(null);
  const openOrders = useRef<string[]>([]);
  const paying = useRef(false);
  const queueScroll = useRef(0);

  // A cashier's queue is not "every unpaid order" — a table still waiting on
  // its food cannot pay yet. Ready first, in the order they became ready.
  const bills = groupBills(orders);
  const readyToPay = bills.filter((o) => needsPayment(o.status));
  const stillServing = bills.filter((o) => !needsPayment(o.status));
  const totalDue = readyToPay.reduce((sum, o) => sum + amountDue(o), 0);

  function select(id: string | null) {
    openBill.current = id;
    openOrders.current = bills.find((b) => b.id === id)?.orders.map((o) => o.id) ?? [];
    setSelectedId(id);
    setLeftOut([]);
    setCashTickedFor(null);
    setReference("");
    // Never the last guest's method: on a long bill the choice is off screen
    // while Confirm is not.
    setMethod("cash");
  }

  function closeBill() {
    select(null);
    if (window.history.state?.cashierBill) window.history.back();
  }

  function loadOrders() {
    api
      .get("/orders")
      .then((r) => {
        const unpaid = (r.data as Order[]).filter(
          (o) => o.status !== "paid" && o.status !== "cancelled"
        );
        setOrders(unpaid);
        // Paid online or by a colleague while it was open here. On a phone the
        // bill is the whole screen, so say why it went.
        if (openBill.current && !paying.current) {
          const now = groupBills(unpaid);
          const bill =
            now.find((b) => b.id === openBill.current) ??
            // Two bills put together keep one id, which may not be this one.
            now.find((b) => b.orders.some((o) => openOrders.current.includes(o.id)));
          if (bill) {
            openBill.current = bill.id;
            openOrders.current = bill.orders.map((o) => o.id);
            setSelectedId(bill.id);
          } else {
            toast("That bill has just been paid or closed", { icon: "ℹ️" });
            closeBill();
          }
        }
      })
      .catch(() => {});
  }

  // Orders, and only orders — the taxonomy decides which events that means.
  useVenueChannel(user?.venue_id, {
    onOrders: loadOrders,
    on: {
      new_order_attendant: (d) =>
        toast(`${d?.table_number ? `Table ${d.table_number}` : "A table"} just ordered`, {
          icon: "🧾",
          duration: 4000,
        }),
      payment_short: (d) =>
        toast(
          `${d.table_label ?? "A guest"} paid ${formatNGN(Number(d.received))} online, but ${formatNGN(Number(d.amount_due))} is still owed`,
          { icon: "⚠️", duration: 15_000 },
        ),
    },
  });

  useEffect(() => {
    loadOrders();
  }, []);

  // Looked up rather than kept as a copy: a table can add a round or have a
  // drink voided while its bill is on screen, and the cashier has to be asking
  // for what is owed now.
  const bill = bills.find((b) => b.id === selectedId) ?? null;
  const chosen = bill?.orders.filter((o) => !leftOut.includes(o.id)) ?? [];
  const selected = bill && combine(bill.id, chosen);

  // The server's figure, never one added up here from the items. It includes
  // service charge and VAT, leaves out voided lines, takes off anything already
  // received online, and is what the payment is checked against.
  const total = selected ? amountDue(selected) : 0;

  // Tied to the bill and the amount, so ticking it for one table cannot carry
  // over to the next, or to a total that has since changed.
  const cashKey = selected ? `${chosen.map((o) => o.id).join()}:${total}` : null;
  const cashConfirmed = cashKey !== null && cashTickedFor === cashKey;

  // On a phone only one of the two is on screen.
  const showingBill = selected !== null || done;

  function openTable(id: string) {
    if (selectedId === null) {
      queueScroll.current = window.scrollY;
      // Gives the phone's Back button something to undo, so it returns to the
      // tables rather than leaving the page.
      window.history.pushState({ cashierBill: true }, "");
    }
    select(id);
  }

  useEffect(() => {
    const onBack = () => select(null);
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, []);

  // A bill opens at its top, and closing it returns to the same place in the
  // queue. On a wide screen the page itself does not scroll, so nothing moves.
  useLayoutEffect(() => {
    window.scrollTo(0, showingBill ? 0 : queueScroll.current);
  }, [showingBill]);

  async function processPayment() {
    if (!selected || chosen.length === 0) return;
    if (method === "cash" && !cashConfirmed) {
      toast.error("Confirm cash received first");
      return;
    }
    if (NEEDS_REFERENCE.includes(method) && reference.trim().length < 4) {
      toast.error("Enter the transfer reference from the guest's payment alert");
      return;
    }
    setProcessing(true);
    paying.current = true;
    try {
      const endpoint = method === "cash" ? "/payments/cash" : "/payments";
      const paidFor =
        chosen.length === 1 ? { order_id: chosen[0].id } : { order_ids: chosen.map((o) => o.id) };
      const body =
        method === "cash"
          ? { ...paidFor, amount: total, cash_confirmed: true }
          : {
              ...paidFor,
              amount: total,
              method,
              // Sent for every non-cash method; the API requires it for the ones
              // where nothing but the cashier's word confirms the money arrived.
              transfer_reference: reference.trim() || undefined,
            };
      await api.post(endpoint, body);
      // Cleared now rather than when the message goes, so a cashier who has
      // already moved on to the next table does not have it closed on them.
      setDone(true);
      closeBill();
      loadOrders();
      setTimeout(() => setDone(false), 2400);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { detail?: string } } })?.response?.data
          ?.detail ?? "Payment failed";
      toast.error(msg);
      // Usually the bill moved on: another round, or paid somewhere else.
      loadOrders();
    } finally {
      setProcessing(false);
      paying.current = false;
    }
  }

  return (
    <div
      className="min-h-dvh md:h-dvh flex flex-col"
      style={{ background: "var(--bg)" }}
    >
      {/* ── Header ── */}
      <header
        className="flex-shrink-0 border-b px-4 md:px-6 py-3 md:py-4 flex items-center justify-between"
        style={{
          background:
            "linear-gradient(180deg, #0A1520 0%, rgba(8,13,20,0.96) 100%)",
          borderColor: "rgba(30,45,66,0.9)",
          backdropFilter: "blur(14px)",
        }}
      >
        <div className="flex items-center gap-3">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center"
            style={{
              background: "rgba(0,212,180,0.1)",
              border: "1px solid rgba(0,212,180,0.2)",
            }}
          >
            <CreditCard size={16} className="text-teal" />
          </div>
          <div>
            <p
              className="font-display font-bold text-sm"
              style={{ color: "var(--text)" }}
            >
              Cashier Terminal
            </p>
            <p className="text-xs" style={{ color: "var(--text-soft)" }}>
              {user?.full_name}
            </p>
          </div>
        </div>
        <button
          onClick={() => {
            logout();
            router.replace("/login");
          }}
          aria-label="Sign out"
          className="p-3.5 -mr-2 rounded-lg transition-colors"
          style={{ color: "var(--text-soft)" }}
          onMouseEnter={(e) => (e.currentTarget.style.color = "#f87171")}
          onMouseLeave={(e) => (e.currentTarget.style.color = "var(--text-soft)")}
        >
          <LogOut size={18} />
        </button>
      </header>

      {/* No overflow on a phone: the page scrolls, and the confirm bar can only
          stick to the bottom of whatever is scrolling. */}
      <div className="flex flex-1 md:min-h-0 md:overflow-hidden">

        {/* ── Left: Order queue ── */}
        <div
          className={`${showingBill ? "hidden md:block" : ""} w-full md:w-[44%] flex-shrink-0 md:border-r md:overflow-y-auto p-4 space-y-3`}
          style={{ borderColor: "#1E2D42" }}
        >
          <div className="flex items-center justify-between mb-1">
            <p
              className="text-xs font-semibold uppercase tracking-widest"
              style={{ color: "var(--text-soft)" }}
            >
              Open Tables
            </p>
            {readyToPay.length > 0 && (
              <span
                className="text-xs font-bold px-2 py-0.5 rounded-full"
                style={{
                  background: "rgba(255,149,0,0.12)",
                  color: "var(--amber)",
                }}
              >
                {readyToPay.length} ready · {formatNGN(totalDue)}
              </span>
            )}
          </div>

          {orders.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20">
              <span className="text-4xl mb-3">🎉</span>
              <p
                className="text-sm font-medium"
                style={{ color: "var(--text-soft)" }}
              >
                All clear
              </p>
              <p className="text-xs mt-1" style={{ color: "var(--text-soft)" }}>
                No unpaid orders
              </p>
            </div>
          ) : (
            [
              { label: "Ready to pay", rows: readyToPay },
              { label: "Still being served", rows: stillServing },
            ]
              .filter((g) => g.rows.length > 0)
              .flatMap((group) => [
                <p
                  key={group.label}
                  className="text-xs font-semibold uppercase tracking-widest px-1 pt-2"
                  style={{ color: "var(--text-soft)" }}
                >
                  {group.label} ({group.rows.length})
                </p>,
                ...group.rows.map((order) => {
              const items = billedItems(order);
              const isSelected = selectedId === order.id;
              return (
                <button
                  key={order.id}
                  onClick={() => {
                    if (!isSelected) openTable(order.id);
                    setDone(false);
                  }}
                  className="w-full rounded-2xl p-4 text-left transition-all"
                  style={{
                    background: isSelected
                      ? "rgba(0,212,180,0.06)"
                      : "#111827",
                    border: isSelected
                      ? "1px solid rgba(0,212,180,0.4)"
                      : "1px solid #1E2D42",
                    boxShadow: isSelected
                      ? "0 0 20px rgba(0,212,180,0.07)"
                      : "none",
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p
                        className="font-semibold text-sm"
                        style={{ color: "var(--text)" }}
                      >
                        {order.table_label ?? "No table"}
                      </p>
                      <p
                        className="text-xs mt-0.5"
                        style={{ color: "var(--text-soft)" }}
                      >
                        {items.length} item
                        {items.length !== 1 ? "s" : ""}
                        {order.orders.length > 1 && ` in ${order.orders.length} orders`} ·{" "}
                        {timeAgo(order.created_at)}
                      </p>
                    </div>
                    <span
                      className="font-display font-bold text-sm flex-shrink-0"
                      style={{
                        color: isSelected ? "var(--teal)" : "var(--text)",
                      }}
                    >
                      {formatNGN(amountDue(order))}
                    </span>
                  </div>
                  {items.slice(0, 2).map((item) => (
                    <p
                      key={item.id}
                      className="text-xs mt-1.5 truncate"
                      style={{ color: "var(--text-soft)" }}
                    >
                      {item.quantity}× {item.name}
                    </p>
                  ))}
                  {items.length > 2 && (
                    <p className="text-xs mt-0.5" style={{ color: "var(--text-soft)" }}>
                      +{items.length - 2} more
                    </p>
                  )}
                </button>
              );
                }),
              ])
          )}

          <ExpiredPasses />
        </div>

        {/* ── Right: Payment panel ── */}
        <div
          className={`${showingBill ? "" : "hidden md:block"} flex-1 min-w-0 md:overflow-y-auto px-4 pt-3 md:px-5 md:pt-5`}
        >

          {done ? (
            /* Success state */
            <div className="flex flex-col items-center justify-center text-center min-h-[70dvh] md:min-h-0 md:h-full gap-4 animate-fade-in">
              <div
                className="w-20 h-20 rounded-3xl flex items-center justify-center"
                style={{
                  background: "rgba(0,212,180,0.1)",
                  border: "1px solid rgba(0,212,180,0.3)",
                  boxShadow: "0 0 44px rgba(0,212,180,0.22)",
                }}
              >
                <CheckCircle size={38} className="text-teal" />
              </div>
              <p
                className="font-display text-2xl font-bold"
                style={{ color: "var(--text)" }}
              >
                Payment Recorded
              </p>
              <p className="text-sm" style={{ color: "var(--text-soft)" }}>
                Exit pass generated — customer is good to go
              </p>
              <button onClick={() => setDone(false)} className="btn-outline md:hidden">
                Back to tables
              </button>
            </div>
          ) : !selected ? (
            /* Empty state */
            <div className="flex flex-col items-center justify-center h-full">
              <div
                className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4"
                style={{
                  background: "rgba(107,122,153,0.06)",
                  border: "1px solid #1E2D42",
                  opacity: 0.4,
                }}
              >
                <CreditCard size={28} style={{ color: "var(--text-soft)" }} />
              </div>
              <p className="text-sm" style={{ color: "var(--text-soft)" }}>
                Select an order to process payment
              </p>
            </div>
          ) : (
            /* Payment form */
            <div className="space-y-5 animate-fade-in">
              <div className="flex items-center gap-1">
                <button
                  onClick={closeBill}
                  aria-label="Back to tables"
                  className="md:hidden p-3 -ml-3"
                  style={{ color: "var(--text-soft)" }}
                >
                  <ChevronLeft size={24} />
                </button>
                <h1
                  className="font-display text-xl font-bold truncate"
                  style={{ color: "var(--text)" }}
                >
                  {bill?.table_label ?? "No table"}
                </h1>
              </div>

              {/* Order summary */}
              <div>
                <p
                  className="text-xs font-semibold uppercase tracking-widest mb-3"
                  style={{ color: "var(--text-soft)" }}
                >
                  Order Summary
                </p>
                <div
                  className="rounded-2xl overflow-hidden"
                  style={{ background: "#111827", border: "1px solid #1E2D42" }}
                >
                  {bill!.orders.map((o, n) => {
                    const included = !leftOut.includes(o.id);
                    return (
                      <div key={o.id} style={{ borderTop: n > 0 ? "1px solid #1E2D42" : "none" }}>
                        {/* One bill can be several orders, and a guest may pay
                            for theirs and go. */}
                        {bill!.orders.length > 1 && (
                          <label className="flex items-center gap-3 px-4 pt-3 pb-1 cursor-pointer">
                            <input
                              type="checkbox"
                              data-order={o.id}
                              checked={included}
                              onChange={() =>
                                setLeftOut((ids) =>
                                  included ? [...ids, o.id] : ids.filter((x) => x !== o.id),
                                )
                              }
                              className="w-5 h-5 accent-teal flex-shrink-0"
                            />
                            <span className="flex-1 text-sm font-semibold" style={{ color: "var(--text)" }}>
                              Order {n + 1}, {formatTime(o.created_at)}
                              {o.order_source === "walk_in" && ", taken by staff"}
                            </span>
                            <span className="text-sm font-semibold" style={{ color: "var(--text)" }}>
                              {formatNGN(amountDue(o))}
                            </span>
                          </label>
                        )}
                        {billedItems(o).map((item) => (
                          <div
                            key={item.id}
                            className={`flex items-start justify-between gap-3 px-4 text-sm ${
                              bill!.orders.length > 1 ? "py-1.5 pl-12 last:pb-3" : "py-3"
                            }`}
                            style={{ opacity: included ? 1 : 0.55 }}
                          >
                            <span style={{ color: "var(--text-soft)" }}>
                              {item.quantity}× {item.name}
                            </span>
                            <span style={{ color: "var(--text)" }}>
                              {formatNGN(item.price * item.quantity)}
                            </span>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                  {/* Shown so the lines add up to the total being asked for. */}
                  {[
                    { label: "Service charge", amount: Number(selected.service_charge ?? 0) },
                    { label: "VAT", amount: Number(selected.vat_amount ?? 0) },
                    { label: "Already paid online", amount: -Number(selected.amount_received ?? 0) },
                  ]
                    .filter((c) => c.amount !== 0)
                    .map((c) => (
                      <div
                        key={c.label}
                        className="flex items-center justify-between px-4 py-3 text-sm"
                        style={{ borderTop: "1px solid #1E2D42", color: "var(--text-soft)" }}
                      >
                        <span>{c.label}</span>
                        <span>{formatNGN(c.amount)}</span>
                      </div>
                    ))}
                  <div
                    className="flex items-center justify-between px-4 py-4"
                    style={{
                      borderTop: "1px solid rgba(0,212,180,0.18)",
                      background: "rgba(0,212,180,0.03)",
                    }}
                  >
                    <span
                      className="font-semibold text-sm"
                      style={{ color: "var(--text-soft)" }}
                    >
                      {Number(selected.amount_received) > 0 ? "Left to pay" : "Total"}
                    </span>
                    <span className="font-display text-2xl font-bold gradient-text">
                      {formatNGN(total)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Payment method */}
              <div>
                <p
                  className="text-xs font-semibold uppercase tracking-widest mb-3"
                  style={{ color: "var(--text-soft)" }}
                >
                  Payment Method
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  {METHODS.map(({ id, label, icon: Icon, color }) => {
                    const active = method === id;
                    return (
                      <button
                        key={id}
                        onClick={() => setMethod(id)}
                        className="py-4 px-4 rounded-2xl text-sm font-semibold flex items-center gap-3 transition-all"
                        style={{
                          background: active ? `${color}12` : "#111827",
                          border: active
                            ? `1px solid ${color}50`
                            : "1px solid #1E2D42",
                          boxShadow: active ? `0 0 22px ${color}14` : "none",
                          color: active ? color : "var(--text-soft)",
                        }}
                      >
                        <Icon
                          size={18}
                          style={{ color: active ? color : "var(--text-soft)" }}
                        />
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {method !== "cash" && (
                <div>
                  <label
                    className="block text-xs font-semibold uppercase tracking-widest mb-2"
                    style={{ color: "var(--text-soft)" }}
                  >
                    Reference{" "}
                    {NEEDS_REFERENCE.includes(method) ? (
                      <span style={{ color: "var(--amber)" }}>· required</span>
                    ) : (
                      <span>(optional)</span>
                    )}
                  </label>
                  <input
                    className="input"
                    placeholder={
                      NEEDS_REFERENCE.includes(method)
                        ? "e.g. GTB/TRF/4471902"
                        : "Transaction reference"
                    }
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                  />
                  {NEEDS_REFERENCE.includes(method) && (
                    <p
                      className="text-xs mt-2 leading-relaxed"
                      style={{ color: "var(--text-soft)" }}
                    >
                      Nothing verifies a transfer typed in here, so it goes to the
                      owner&apos;s shift report to be matched against the bank
                      statement. To have it confirmed automatically, ask the guest
                      to pay from their own phone instead.
                    </p>
                  )}
                </div>
              )}

              {/* Stays in reach however long the bill is. */}
              <div
                className="sticky bottom-0 -mx-4 md:-mx-5 px-4 md:px-5 pt-3 pb-4 space-y-3 border-t"
                style={{ background: "var(--bg)", borderColor: "#1E2D42" }}
              >
              {method === "cash" && (
                <label
                  className="flex items-center gap-3 cursor-pointer py-3.5 px-4 rounded-xl"
                  style={{
                    background: "rgba(0,212,180,0.04)",
                    border: "1px solid rgba(0,212,180,0.14)",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={cashConfirmed}
                    onChange={(e) => setCashTickedFor(e.target.checked ? cashKey : null)}
                    className="w-5 h-5 rounded accent-teal flex-shrink-0"
                  />
                  <span className="text-sm" style={{ color: "var(--text-soft)" }}>
                    Cash received —{" "}
                    <span className="font-semibold text-teal">
                      {formatNGN(total)}
                    </span>
                  </span>
                </label>
              )}

              <button
                onClick={processPayment}
                disabled={processing || chosen.length === 0 || (method === "cash" && !cashConfirmed)}
                className="btn-teal w-full py-4 text-base"
              >
                {processing ? "Processing…" : `Confirm ${METHODS.find((m) => m.id === method)?.label.toLowerCase()} · ${formatNGN(total)}`}
              </button>
              <button
                onClick={closeBill}
                className="hidden md:block w-full text-sm py-2"
                style={{ color: "var(--text-soft)" }}
              >
                Cancel
              </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function CashierPage() {
  return (
    <AuthGuard allowedRoles={["cashier", "owner"]}>
      <CashierContent />
    </AuthGuard>
  );
}
