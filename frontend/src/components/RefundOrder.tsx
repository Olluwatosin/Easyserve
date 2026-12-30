"use client";

import { useRef, useState } from "react";
import toast from "react-hot-toast";
import { api } from "@/lib/api";
import { newRequestId } from "@/lib/offline";
import { orderTotal } from "@/lib/tableLive";
import { formatNGN } from "@/lib/utils";

interface RefundableOrder {
  id: string;
  total_amount: number;
  service_charge?: number;
  vat_amount?: number;
  grand_total?: number;
  amount_refunded?: number;
  items: { id: string; name: string; quantity: number; price: number; status: string }[];
}

const METHODS = [
  { id: "cash", label: "Cash" },
  { id: "transfer", label: "Transfer" },
  { id: "card", label: "POS reversal" },
  { id: "online", label: "Paystack dashboard" },
] as const;

const box = { background: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)" };

/**
 * Record money given back on a paid order.
 *
 * It does not send anything, and says so: an owner who thinks the guest has been
 * paid when nothing has moved is worse off than one with no button at all.
 */
export default function RefundOrder({
  order,
  onDone,
}: {
  order: RefundableOrder;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<(typeof METHODS)[number]["id"]>("cash");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  // One id for this refund however many times it is sent, so a retry after a
  // dropped connection does not record it twice.
  const requestId = useRef<string | null>(null);

  const left = Math.max(
    0,
    Math.round((orderTotal(order) - Number(order.amount_refunded ?? 0)) * 100) / 100,
  );
  if (left <= 0) return null;

  const lines = order.items.filter((i) => i.status !== "cancelled");
  const subtotal = Number(order.total_amount);

  function toggle(id: string) {
    const next = picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id];
    setPicked(next);
    // The guest paid service charge and VAT on these lines too, so their share
    // goes back with them.
    const worth = lines
      .filter((i) => next.includes(i.id))
      .reduce((s, i) => s + i.price * i.quantity, 0);
    const share = subtotal > 0 ? (worth * orderTotal(order)) / subtotal : 0;
    setAmount(next.length ? String(Math.min(left, Math.round(share * 100) / 100)) : "");
  }

  const value = Number(amount);
  const ready = value > 0 && value <= left && reason.trim().length >= 3;

  async function save() {
    setSaving(true);
    requestId.current ??= newRequestId();
    try {
      await api.post("/payments/refunds", {
        id: requestId.current,
        order_id: order.id,
        amount: value,
        method,
        reason: reason.trim(),
        item_ids: picked,
      });
      toast.success(`Refund of ${formatNGN(value)} recorded`);
      requestId.current = null;
      setOpen(false);
      setPicked([]);
      setAmount("");
      setReason("");
      onDone();
    } catch (err: unknown) {
      const response = (err as { response?: { data?: { detail?: unknown } } })?.response;
      // Refused, so nothing was recorded and a corrected refund is a new one.
      // With no answer at all it may have been, so the id is kept.
      if (response) requestId.current = null;
      const detail = response?.data?.detail;
      toast.error(typeof detail === "string" ? detail : "Could not record the refund. Try again");
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="btn-outline text-sm py-2.5 px-5">
        Refund
      </button>
    );
  }

  return (
    <div
      className="rounded-[14px] border p-5 space-y-4"
      style={{ borderColor: "var(--border)", background: "var(--bg-card)" }}
    >
      <div>
        <p className="font-display font-semibold" style={{ color: "var(--text)" }}>
          Record a refund
        </p>
        <p className="text-sm mt-1" style={{ color: "var(--amber)" }}>
          This does not send any money. Give it back yourself, then record it here.
        </p>
      </div>

      <fieldset>
        <legend className="text-sm mb-2" style={{ color: "var(--text-soft)" }}>
          What is it for? Items not served yet will be cancelled.
        </legend>
        {lines.map((i) => (
          <label
            key={i.id}
            className="flex items-center gap-3 py-2 text-sm cursor-pointer"
            style={{ color: "var(--text)" }}
          >
            <input
              type="checkbox"
              checked={picked.includes(i.id)}
              onChange={() => toggle(i.id)}
              className="w-4 h-4"
            />
            <span className="flex-1">
              {i.quantity}× {i.name}
            </span>
            <span>{formatNGN(i.price * i.quantity)}</span>
          </label>
        ))}
      </fieldset>

      <div className="grid sm:grid-cols-2 gap-4">
        <label className="text-sm block" style={{ color: "var(--text-soft)" }}>
          Amount in naira (up to {formatNGN(left)})
          <input
            type="number"
            inputMode="decimal"
            min={0}
            max={left}
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="mt-1.5 w-full rounded-xl px-3 py-2.5"
            style={box}
          />
        </label>
        <label className="text-sm block" style={{ color: "var(--text-soft)" }}>
          How it was returned
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value as typeof method)}
            className="mt-1.5 w-full rounded-xl px-3 py-2.5"
            style={box}
          >
            {METHODS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="text-sm block" style={{ color: "var(--text-soft)" }}>
        Reason
        <input
          type="text"
          maxLength={200}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="For example: ran out after they paid"
          className="mt-1.5 w-full rounded-xl px-3 py-2.5"
          style={box}
        />
      </label>

      <div className="flex gap-3">
        <button
          onClick={save}
          disabled={!ready || saving}
          className="btn-teal text-sm py-2.5 px-5 disabled:opacity-50"
        >
          {saving ? "Recording…" : value > 0 ? `Record refund of ${formatNGN(value)}` : "Record refund"}
        </button>
        <button
          onClick={() => setOpen(false)}
          disabled={saving}
          className="btn-outline text-sm py-2.5 px-5"
        >
          Close
        </button>
      </div>
    </div>
  );
}
