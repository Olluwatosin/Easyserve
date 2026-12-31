"use client";

import { useEffect, useState } from "react";
import { Users } from "lucide-react";
import toast from "react-hot-toast";

import { publicApi as api } from "@/lib/publicApi";
import { formatTime } from "@/lib/utils";

export interface OpenBill {
  bill_id: string;
  started_at: string;
  items: number;
}

const APART = "es_apart:";

/**
 * Offers a guest the bill already open at their table.
 *
 * Asked, never assumed: two parties can share a long table, and nobody should
 * sit down to a stranger's bill. "Separate" is remembered for this visit so it
 * is asked once.
 */
export default function JoinBill({
  qrToken,
  session,
  bills,
  onJoined,
}: {
  qrToken: string;
  session: string;
  bills: OpenBill[];
  onJoined: () => void;
}) {
  const [apart, setApart] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // After mount: the server has no localStorage to agree with.
  useEffect(() => {
    try {
      setApart(JSON.parse(localStorage.getItem(APART + session) ?? "[]"));
    } catch {
      setApart([]);
    }
  }, [session]);

  const offered = apart === null ? [] : bills.filter((b) => !apart.includes(b.bill_id));
  if (offered.length === 0) return null;

  async function join(billId: string) {
    setBusy(billId);
    try {
      await api.post(`/customer/bills/${qrToken}/join`, { session_token: session, bill_id: billId });
      toast.success("You are on the same bill now");
      onJoined();
    } catch (err: unknown) {
      toast.error(
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ??
          "Could not join that bill. Try again.",
      );
      onJoined(); // Usually it was paid while this was on screen.
    } finally {
      setBusy(null);
    }
  }

  function keepApart() {
    const next = [...(apart ?? []), ...offered.map((b) => b.bill_id)];
    setApart(next);
    try {
      localStorage.setItem(APART + session, JSON.stringify(next));
    } catch {
      /* private browsing: asked again after a reload */
    }
  }

  const several = offered.length > 1;
  return (
    <section
      aria-label="Join a bill at this table"
      className="rounded-2xl p-5"
      style={{ background: "var(--bg-card)", border: "1px solid rgba(0,212,180,0.35)" }}
    >
      <div className="flex items-start gap-3">
        <Users size={20} className="text-teal flex-shrink-0 mt-0.5" aria-hidden />
        <div>
          <h2 className="font-display font-bold" style={{ color: "var(--text)" }}>
            {several ? "Are you with a group here?" : "Are you with the group here?"}
          </h2>
          <p className="text-sm mt-1.5 leading-relaxed" style={{ color: "var(--text-soft)" }}>
            {several
              ? "This table has more than one open bill."
              : `This table has an open bill, started at ${formatTime(offered[0].started_at)}.`}{" "}
            If you join, everyone on it sees all the orders, and one person can pay for everything.
          </p>
        </div>
      </div>
      <div className="mt-4 space-y-2.5">
        {offered.map((b) => (
          <button
            key={b.bill_id}
            onClick={() => join(b.bill_id)}
            disabled={busy !== null}
            className="btn-teal w-full"
          >
            {busy === b.bill_id
              ? "Joining…"
              : several
                ? `Join the ${formatTime(b.started_at)} bill (${b.items} ${b.items === 1 ? "item" : "items"})`
                : "Join their bill"}
          </button>
        ))}
        <button onClick={keepApart} disabled={busy !== null} className="btn-outline w-full">
          Keep mine separate
        </button>
      </div>
    </section>
  );
}
