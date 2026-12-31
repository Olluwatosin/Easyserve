"use client";

import { use, useEffect, useState } from "react";
import { publicApi as api } from "@/lib/publicApi";
import { useReconnectingWS } from "@/lib/ws";
import { formatNGN, timeAgo } from "@/lib/utils";
import { isUnpaid } from "@/lib/orderStatus";
import { amountDue, orderTotal } from "@/lib/tableLive";
import { CheckCircle, Clock, Star, ChevronRight, MessageCircle, Users, CreditCard } from "lucide-react";
import toast from "react-hot-toast";
import { EsLogo } from "@/components/EsLogo";
import { QRCodeSVG } from "qrcode.react";
import { WS_URL } from "@/lib/env";
import { OrderTracker } from "@/components/OrderTracker";
import JoinBill, { type OpenBill } from "@/components/JoinBill";

const STATUS_COLOR: Record<string, string> = {
  pending: "#FF9500",
  preparing: "#FF9500",
  ready: "#00D4B4",
  delivered: "#00D4B4",
  paid: "#00D4B4",
};

const STATUS_LABEL: Record<string, string> = {
  open: "Ordered",
  partially_served: "Part served",
  fully_served: "Served",
  cancelled: "Cancelled",
  pending: "Pending",
  preparing: "Preparing",
  ready: "Ready",
  delivered: "Delivered",
  paid: "Paid",
};

interface OrderData {
  id: string;
  /** Who put it on this bill. Missing from an older API: it was all theirs. */
  placed_by?: "you" | "staff" | "guest";
  status: string;
  total_amount: number;
  service_charge: number;
  vat_amount: number;
  grand_total: number;
  amount_received?: number;
  amount_refunded?: number;
  items: Array<{
    id: string;
    name: string;
    quantity: number;
    price: number;
    status: string;
    item_type?: string;
    accepted_at?: string | null;
    ready_at?: string | null;
    prep_minutes?: number | null;
  }>;
  created_at: string;
}

interface ExitPass {
  token: string;
  short_code: string | null;
  /** "unpaid": there is a pass, but a later round has not been paid for. */
  status: "valid" | "unpaid" | "expired" | "used";
  expires_at: string;
}

const PLACED_BY = { you: "You ordered", staff: "Taken by staff", guest: "Somebody at your table" };

export default function BillPage({
  params,
}: {
  params: Promise<{ session_token: string }>;
}) {
  const { session_token } = use(params);
  const [orders, setOrders] = useState<OrderData[]>([]);
  const [exitPass, setExitPass] = useState<ExitPass | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [paying, setPaying] = useState(false);
  const [canPayOnline, setCanPayOnline] = useState<boolean | null>(null);
  // "test" | "live" | "unknown". Shown to the guest when it is not live, so
  // nobody has to ask a colleague whether real money is about to move.
  const [payMode, setPayMode] = useState<string | null>(null);
  const [splitBy, setSplitBy] = useState(1);
  const [others, setOthers] = useState<{ qr_token: string | null; bills: OpenBill[] } | null>(null);

  function load() {
    api.get(`/customer/orders/${session_token}`).then((r) => setOrders(r.data));
    api
      .get(`/customer/exit-pass/${session_token}`)
      .then((r) => setExitPass(r.data))
      .catch(() => {});
    api
      .get(`/customer/open-bills/${session_token}`)
      .then((r) => setOthers(r.data))
      .catch(() => {});
  }

  useEffect(() => {
    api
      .get(`/customer/pay-options/${session_token}`)
      .then((r) => {
        setCanPayOnline(Boolean(r.data?.online));
        setPayMode(typeof r.data?.mode === "string" ? r.data.mode : null);
      })
      .catch(() => setCanPayOnline(false));
  }, [session_token]);

  useEffect(() => {
    load();
  }, [session_token]);

  useReconnectingWS(
    `${WS_URL}/ws/customer/${session_token}`,
    (msg) => {
      // The guest's own item transitions — the whole point of the tracker.
      // Without this the progress would only move on a manual refresh.
      if (msg.event === "item_status_update" || msg.event === "bill_updated") {
        load();
      }
      if (msg.event === "bill_joined") {
        load();
        toast("Somebody at your table joined your bill", { icon: "👋" });
      }
      if (msg.event === "refund_recorded") {
        load();
        toast.success("The venue has recorded a refund on your bill.");
      }
      if (msg.event === "payment_short") {
        load();
        toast.error("An online payment did not cover the whole bill. See what is left below.", {
          duration: 10_000,
        });
      }
      if (
        msg.event === "payment_confirmed" ||
        msg.event === "exit_pass_ready"
      ) {
        load();
        toast.success(
          msg.event === "payment_confirmed"
            ? "Payment confirmed! Your exit pass is ready."
            : "Your new exit pass is ready.",
        );
      }
    }
  );

  const subtotal = orders.reduce((s, o) => s + Number(o.total_amount ?? 0), 0);
  const serviceCharge = orders.reduce((s, o) => s + Number(o.service_charge ?? 0), 0);
  const vat = orders.reduce((s, o) => s + Number(o.vat_amount ?? 0), 0);
  const total = subtotal + serviceCharge + vat;

  // What is left, which is the only figure a guest can act on. A round paid for
  // earlier stays on the page as a record, but asking for it again is how
  // somebody pays twice. A round with everything voided owes nothing.
  const unpaid = orders.filter((o) => isUnpaid(o.status) && amountDue(o) > 0);
  const due = unpaid.reduce((s, o) => s + amountDue(o), 0);
  // Paid online, but short of the bill: the round stays open for the rest.
  const received = unpaid.reduce((s, o) => s + Number(o.amount_received ?? 0), 0);
  const paid =
    received +
    orders.filter((o) => o.status === "paid").reduce((s, o) => s + orderTotal(o), 0);
  const refunded = orders.reduce((s, o) => s + Number(o.amount_refunded ?? 0), 0);
  const allPaid = unpaid.length === 0 && orders.some((o) => o.status === "paid");

  /** Paying and being served are different things, and a guest can do the first
      long before the second. Saying "settled" over a drink that has not been
      made reads as "we are finished with you", so the page has to know the
      difference rather than treating paid as done. */
  const stillComing = orders.some((o) =>
    o.items.some((i) => ["pending", "preparing", "ready"].includes(i.status)),
  );
  // Friends on one bill: any of them can pay for all of it, or only their own.
  const shared = orders.some((o) => (o.placed_by ?? "you") !== "you");
  const mine = unpaid.filter((o) => (o.placed_by ?? "you") === "you");
  const mineDue = mine.reduce((s, o) => s + amountDue(o), 0);

  async function payOnline(which: OrderData[]) {
    if (which.length === 0) return;
    setPaying(true);
    try {
      const { data } = await api.post(`/customer/pay/${session_token}`, {
        order_ids: which.map((o) => o.id),
      });
      window.location.assign(data.authorization_url);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { detail?: string } } })?.response?.data
          ?.detail ?? "Online payment unavailable — please see the cashier";
      toast.error(msg);
      setPaying(false);
    }
  }

  function whatsAppReceipt() {
    const lines = orders.flatMap((o) =>
      o.items
        .filter((i) => i.status !== "cancelled")
        .map((i) => `${i.quantity}x ${i.name} — ${formatNGN(i.price * i.quantity)}`)
    );
    const text = encodeURIComponent(
      `🧾 My bill\n${lines.join("\n")}\n\nSubtotal: ${formatNGN(subtotal)}` +
        (serviceCharge > 0 ? `\nService: ${formatNGN(serviceCharge)}` : "") +
        (vat > 0 ? `\nVAT: ${formatNGN(vat)}` : "") +
        `\nTotal: ${formatNGN(total)}` +
        (paid > 0 && due > 0
          ? `\nAlready paid: ${formatNGN(paid)}\nLeft to pay: ${formatNGN(due)}`
          : "") +
        (refunded > 0 ? `\nRefunded: ${formatNGN(refunded)}` : "") +
        `\n\nvia EasyServe`
    );
    window.open(`https://wa.me/?text=${text}`, "_blank");
  }

  async function submitFeedback() {
    if (!rating) return;
    const paidOrder = orders.find((o) => o.status === "paid");
    try {
      await api.post(`/customer/feedback/${paidOrder?.id ?? ""}`, {
        rating,
        comment: comment || null,
      });
      toast.success("Thank you for your feedback!");
      setFeedbackOpen(false);
    } catch {
      toast.error("Could not submit feedback");
    }
  }

  return (
    <div className="min-h-screen pb-12" style={{ background: "var(--bg)" }}>

      {/* ── Hero header ── */}
      <div
        className="relative overflow-hidden"
        style={{
          background: "linear-gradient(180deg, #0A1520 0%, #080D14 100%)",
          borderBottom: "1px solid #1E2D42",
        }}
      >
        {/* Subtle gradient sheen — no remote images, kind to mobile data */}
        <div
          className="absolute inset-0 opacity-30"
          style={{
            background:
              "radial-gradient(ellipse at top right, rgba(0,212,180,0.15) 0%, transparent 60%)",
          }}
        />
        <div className="relative z-10 px-5 py-6">
          <EsLogo size={36} className="mb-4" />
          <p
            className="font-display text-2xl font-bold"
            style={{ color: "var(--text)" }}
          >
            {allPaid ? (stillComing ? "Paid — order on its way" : "Your Night, Settled ✓") : "Your Bill"}
          </p>
          {orders[0] && (
            <p className="text-xs mt-1" style={{ color: "var(--muted)" }}>
              {timeAgo(orders[0].created_at)}
            </p>
          )}
        </div>
      </div>

      <div className="px-4 py-5 space-y-4">

        {/* ── Where's my order ──
            Shown only while something is still coming. Once everything is
            served this collapses away rather than lingering as a wall of
            ticks — the guest's attention should move to the bill. */}
        {stillComing && (
          <div className="mb-5">
            <p
              className="text-xs font-semibold uppercase tracking-widest mb-2.5"
              style={{ color: "var(--muted)" }}
            >
              {allPaid ? "Still coming" : "Your order"}
            </p>
            <OrderTracker
              items={orders.flatMap((o) =>
                o.items.map((i) => ({ ...i, item_type: i.item_type ?? "other" })),
              )}
            />
          </div>
        )}

        {due > 0 && others?.qr_token && (
          <JoinBill
            qrToken={others.qr_token}
            session={session_token}
            bills={others.bills}
            onJoined={load}
          />
        )}

        {/* ── Order items ── */}
        {orders.map((order) => (
          <div
            key={order.id}
            className="rounded-2xl overflow-hidden"
            style={{ background: "#111827", border: "1px solid #1E2D42" }}
          >
            <div
              className="px-4 py-3 flex items-center justify-between"
              style={{ borderBottom: "1px solid #1E2D42" }}
            >
              <span
                className="text-sm font-semibold"
                style={{ color: "var(--text-soft)" }}
              >
                {shared ? PLACED_BY[order.placed_by ?? "you"] : "Order"}
              </span>
              {/* An order can be paid and not yet made — a guest who settles up
                  front is still waiting for the drink. The pill said only
                  "Paid", directly above a tracker saying "Sent", and the two
                  read as a contradiction rather than as two true facts. */}
              {(() => {
                const waiting = order.items.some((i) =>
                  ["pending", "preparing", "ready"].includes(i.status),
                );
                const paidAndWaiting = order.status === "paid" && waiting;
                const colour = paidAndWaiting
                  ? "#FFB347"
                  : STATUS_COLOR[order.status] ?? "#8E9BB5";
                return (
                  <span
                    className="text-xs font-semibold px-2.5 py-0.5 rounded-full"
                    style={{ background: `${colour}15`, color: colour }}
                  >
                    {paidAndWaiting
                      ? "Paid · still coming"
                      : STATUS_LABEL[order.status] ?? order.status}
                  </span>
                );
              })()}
            </div>

            <div
              className="divide-y"
              style={{ borderColor: "#1E2D42" }}
            >
              {order.items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between px-4 py-3 text-sm"
                >
                  <div className="flex items-center gap-2">
                    <span>
                      {item.item_type === "drink" ? "🍸" : "🍽️"}
                    </span>
                    <span style={{ color: "var(--text-soft)" }}>
                      {item.quantity}× {item.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 flex-shrink-0">
                    <span
                      className="text-xs capitalize"
                      style={{
                        color: STATUS_COLOR[item.status] ?? "var(--muted)",
                      }}
                    >
                      {STATUS_LABEL[item.status] ?? item.status}
                    </span>
                    {/* Struck through when voided: it is not in the total. */}
                    <span
                      className="font-medium"
                      style={
                        item.status === "cancelled"
                          ? { color: "var(--muted)", textDecoration: "line-through" }
                          : { color: "var(--text)" }
                      }
                    >
                      {formatNGN(item.price * item.quantity)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}

        {/* ── Bill summary ── */}
        {orders.length > 0 && (
          <div
            className="rounded-2xl px-5 py-4 space-y-2"
            style={{
              background:
                "linear-gradient(135deg, rgba(0,212,180,0.06) 0%, rgba(0,144,107,0.03) 100%)",
              border: "1px solid rgba(0,212,180,0.2)",
            }}
          >
            <div className="flex items-center justify-between text-sm">
              <span style={{ color: "var(--muted)" }}>Subtotal</span>
              <span style={{ color: "var(--text-soft)" }}>{formatNGN(subtotal)}</span>
            </div>
            {serviceCharge > 0 && (
              <div className="flex items-center justify-between text-sm">
                <span style={{ color: "var(--muted)" }}>Service charge</span>
                <span style={{ color: "var(--text-soft)" }}>{formatNGN(serviceCharge)}</span>
              </div>
            )}
            {vat > 0 && (
              <div className="flex items-center justify-between text-sm">
                <span style={{ color: "var(--muted)" }}>VAT</span>
                <span style={{ color: "var(--text-soft)" }}>{formatNGN(vat)}</span>
              </div>
            )}
            {paid > 0 && due > 0 && (
              <>
                <div className="flex items-center justify-between text-sm">
                  <span style={{ color: "var(--muted)" }}>Total</span>
                  <span style={{ color: "var(--text-soft)" }}>{formatNGN(total)}</span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span style={{ color: "var(--muted)" }}>Already paid</span>
                  <span style={{ color: "var(--teal)" }}>−{formatNGN(paid)}</span>
                </div>
              </>
            )}
            <div
              className="flex items-center justify-between pt-2"
              style={{ borderTop: "1px solid rgba(0,212,180,0.15)" }}
            >
              <span className="font-semibold text-sm" style={{ color: "var(--muted)" }}>
                {allPaid ? "Total paid" : paid > 0 ? "Left to pay" : "Total"}
              </span>
              <span className="font-display text-3xl font-bold gradient-text">
                {formatNGN(allPaid ? paid : due)}
              </span>
            </div>
            {refunded > 0 && (
              <div className="flex items-center justify-between text-sm">
                <span style={{ color: "var(--muted)" }}>Refunded by the venue</span>
                <span style={{ color: "var(--text-soft)" }}>{formatNGN(refunded)}</span>
              </div>
            )}
          </div>
        )}

        {/* Stays on the page: the guest may have been in the payment app when the
            message arrived, and believes they have paid. */}
        {received > 0 && (
          <p
            role="status"
            className="text-sm px-5 py-4 rounded-2xl"
            style={{
              color: "var(--amber)",
              background: "rgba(255,149,0,0.07)",
              border: "1px solid rgba(255,149,0,0.22)",
            }}
          >
            We received {formatNGN(received)} online, but it did not cover the whole bill.
            Pay the {formatNGN(due)} left to get your exit pass.
          </p>
        )}

        {/* ── Split between friends ── */}
        {due > 0 && (
          <div
            className="rounded-2xl px-5 py-4"
            style={{ background: "#111827", border: "1px solid #1E2D42" }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users size={16} style={{ color: "var(--muted)" }} />
                <span className="text-sm" style={{ color: "var(--text-soft)" }}>
                  Split between
                </span>
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setSplitBy(Math.max(1, splitBy - 1))}
                  className="w-8 h-8 rounded-lg text-lg font-bold"
                  style={{ background: "#1A2535", color: "var(--text)" }}
                >
                  −
                </button>
                <span className="font-semibold tabular-nums w-6 text-center" style={{ color: "var(--text)" }}>
                  {splitBy}
                </span>
                <button
                  onClick={() => setSplitBy(Math.min(20, splitBy + 1))}
                  className="w-8 h-8 rounded-lg text-lg font-bold"
                  style={{ background: "#1A2535", color: "var(--text)" }}
                >
                  +
                </button>
              </div>
            </div>
            {splitBy > 1 && (
              <p className="text-sm mt-3 text-center" style={{ color: "var(--teal)" }}>
                {formatNGN(Math.ceil(due / splitBy))} each
              </p>
            )}
          </div>
        )}

        {/* ── Payment actions ── */}
        {due > 0 && (
          <div className="space-y-3">
            {/* Only offered when the venue can actually take it. A button that
                answers with an error teaches the guest the system is broken,
                rather than that this venue takes cash. */}
            {canPayOnline && (
              <button
                onClick={() => payOnline(unpaid)}
                disabled={paying}
                className="btn-teal w-full flex items-center justify-center gap-2"
              >
                <CreditCard size={16} />
                {paying ? "Opening secure checkout…" : `Pay ${formatNGN(due)} online`}
              </button>
            )}
            {canPayOnline && mine.length > 0 && mine.length < unpaid.length && (
              <button onClick={() => payOnline(mine)} disabled={paying} className="btn-outline w-full">
                Pay only my orders, {formatNGN(mineDue)}
              </button>
            )}
            {canPayOnline && (
              <p className="text-xs text-center" style={{ color: "var(--text-soft)" }}>
                Transfer, card or USSD.
                {mine.length > 0 && mine.length < unpaid.length &&
                  " If you pay only for yours, you get your own exit pass and can leave first."}
              </p>
            )}

            {/* Said on the screen rather than in a briefing document. A tester
                who cannot tell which mode they are in either puts a real card
                into a test, or reports a declined test card as a fault. */}
            {canPayOnline && payMode && payMode !== "live" && (
              <p
                className="text-xs text-center px-4 py-2 rounded-xl"
                style={{
                  color: "var(--amber)",
                  background: "rgba(255,149,0,0.07)",
                  border: "1px solid rgba(255,149,0,0.22)",
                }}
              >
                {payMode === "test"
                  ? "Test mode — no real money will be taken. Use a test card only."
                  : "Payment provider not fully configured — do not use a real card."}
              </p>
            )}
            <div
              className="rounded-2xl px-5 py-4 flex items-center gap-3"
              style={{
                background: "rgba(255,149,0,0.05)",
                border: "1px solid rgba(255,149,0,0.2)",
              }}
            >
              <Clock
                size={16}
                style={{ color: "var(--amber)", flexShrink: 0 }}
              />
              <p className="text-sm" style={{ color: "var(--text-soft)" }}>
                {canPayOnline
                  ? "Or pay cash / POS at the cashier to collect your exit pass."
                  : "Pay cash, POS or transfer at the cashier to collect your exit pass."}
              </p>
            </div>
          </div>
        )}

        {/* ── WhatsApp receipt ── */}
        {orders.length > 0 && (
          <button
            onClick={whatsAppReceipt}
            className="w-full rounded-2xl px-5 py-4 flex items-center justify-center gap-2 text-sm font-medium"
            style={{
              background: "rgba(37,211,102,0.06)",
              border: "1px solid rgba(37,211,102,0.25)",
              color: "#25D366",
            }}
          >
            <MessageCircle size={16} />
            Send receipt to WhatsApp
          </button>
        )}

        {/* ── Exit Pass ── */}
        {exitPass && (
          <div
            className="rounded-3xl overflow-hidden"
            style={{
              background: "#111827",
              border:
                exitPass.status === "valid"
                  ? "2px solid rgba(0,212,180,0.5)"
                  : exitPass.status === "used"
                  ? "2px solid #1E2D42"
                  : "2px solid rgba(248,113,113,0.4)",
            }}
          >
            {/* Pass header */}
            <div
              className="px-5 py-4 flex items-center justify-between"
              style={{
                background:
                  exitPass.status === "valid"
                    ? "rgba(0,212,180,0.06)"
                    : "rgba(26,37,53,0.5)",
                borderBottom:
                  exitPass.status === "valid"
                    ? "1px solid rgba(0,212,180,0.2)"
                    : "1px solid #1E2D42",
              }}
            >
              <div>
                <p
                  className="font-display font-bold text-sm"
                  style={{ color: "var(--text)" }}
                >
                  Exit Pass
                </p>
                <p
                  className="text-xs mt-0.5"
                  style={{
                    color:
                      exitPass.status === "valid"
                        ? "var(--teal)"
                        : exitPass.status === "used"
                        ? "var(--muted)"
                        : "#f87171",
                  }}
                >
                  {exitPass.status === "valid"
                    ? "Valid — show to security at the exit"
                    : exitPass.status === "used"
                    ? "Already scanned"
                    : exitPass.status === "unpaid"
                    ? "Paused — pay for your latest round to leave"
                    : "Expired — see cashier"}
                </p>
              </div>
              {exitPass.status === "valid" && (
                <CheckCircle size={20} className="text-teal" />
              )}
            </div>

            {/* QR code */}
            {exitPass.status === "valid" && (
              <div className="p-6 flex flex-col items-center gap-4">
                {/* Two things about this code are deliberate, because the
                    first build of it got both wrong and security could not
                    scan a single pass at the door.

                    **It is dark on white.** It used to be teal on navy, which
                    matches the rest of the page and is an *inverted* QR —
                    scanners look for a dark pattern on a light field, and most
                    decoders (html5-qrcode and ZXing included) will not try the
                    other polarity. It looked like a QR code to a person and was
                    not one to a camera.

                    **It carries the short code, not the token.** The token is
                    171 characters, which packs into a grid so fine that on a
                    phone screen, at an angle, under a door light, there is not
                    enough contrast per module to resolve. Six characters fit in
                    the smallest grid there is, at the highest error correction,
                    so it survives a cracked screen and a smeared lens. The
                    token is not a secret being protected by length here — the
                    scan is authenticated by the guard's own login, and the pass
                    dies on first use. */}
                <div
                  className="p-4 rounded-2xl animate-glow-teal"
                  style={{
                    background: "#FFFFFF",
                    border: "1px solid rgba(0,212,180,0.3)",
                  }}
                >
                  <QRCodeSVG
                    value={exitPass.short_code ?? exitPass.token}
                    size={180}
                    bgColor="#FFFFFF"
                    fgColor="#0A1420"
                    marginSize={2}
                    level="H"
                  />
                </div>
                {/* The typable half. A camera fails on a cracked screen, at a
                    low brightness, or in the glare of a door light — and then
                    the guest is arguing with security instead of leaving. */}
                {exitPass.short_code && (
                  <div className="flex flex-col items-center gap-1">
                    <p
                      className="text-xs uppercase tracking-widest"
                      style={{ color: "var(--muted)" }}
                    >
                      or read this out
                    </p>
                    <p
                      className="font-display font-bold tabular-nums"
                      style={{
                        fontSize: 34,
                        letterSpacing: "0.22em",
                        color: "var(--teal)",
                      }}
                    >
                      {exitPass.short_code}
                    </p>
                  </div>
                )}
                <p
                  className="text-xs text-center"
                  style={{ color: "var(--muted)" }}
                >
                  Show the code to security on your way out
                </p>
              </div>
            )}
          </div>
        )}

        {/* ── Feedback ── */}
        {allPaid && !feedbackOpen && (
          <button
            onClick={() => setFeedbackOpen(true)}
            className="w-full rounded-2xl px-5 py-4 flex items-center justify-between transition-all"
            style={{ background: "#111827", border: "1px solid #1E2D42" }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.borderColor =
                "rgba(0,212,180,0.3)";
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.borderColor =
                "#1E2D42";
            }}
          >
            <div className="flex items-center gap-3">
              <Star size={18} style={{ color: "var(--amber)" }} />
              <span
                className="text-sm font-medium"
                style={{ color: "var(--text-soft)" }}
              >
                Rate your experience
              </span>
            </div>
            <ChevronRight size={16} style={{ color: "var(--muted)" }} />
          </button>
        )}

        {feedbackOpen && (
          <div
            className="rounded-2xl p-5 space-y-5 animate-fade-in"
            style={{ background: "#111827", border: "1px solid #1E2D42" }}
          >
            <p
              className="font-display font-bold text-base"
              style={{ color: "var(--text)" }}
            >
              How was your experience?
            </p>
            <div className="flex gap-3 justify-center">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  onClick={() => setRating(n)}
                  className="text-3xl transition-all duration-150"
                  style={{
                    transform: n <= rating ? "scale(1.25)" : "scale(0.9)",
                    filter:
                      n <= rating
                        ? "saturate(1) drop-shadow(0 0 8px rgba(255,149,0,0.5))"
                        : "saturate(0) opacity(0.35)",
                  }}
                >
                  ⭐
                </button>
              ))}
            </div>
            <textarea
              className="input resize-none"
              rows={3}
              placeholder="Any comments? (optional)"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            <button
              onClick={submitFeedback}
              disabled={!rating}
              className="btn-teal w-full"
            >
              Submit Feedback
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
