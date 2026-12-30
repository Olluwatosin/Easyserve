"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import toast from "react-hot-toast";

import { api } from "@/lib/api";
import { formatNGN, timeAgo } from "@/lib/utils";

interface ExpiredPass {
  order_id: string;
  table_label: string | null;
  amount: number;
  expired_at: string;
}

/**
 * Paid guests whose exit pass ran out before they left.
 *
 * The door sends them back here, and there was nothing here to help them: the
 * order is paid, so it is no longer in the queue. Closed until it is needed,
 * because a venue with nobody on the door will have a long list by midnight.
 */
export default function ExpiredPasses() {
  const [open, setOpen] = useState(false);
  const [passes, setPasses] = useState<ExpiredPass[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Kept on screen: a guest whose phone has died needs it read out to them.
  const [renewed, setRenewed] = useState<{ table: string; code: string } | null>(null);

  function load() {
    api
      .get("/exit-pass/expired")
      .then((r) => setPasses(r.data))
      .catch(() => toast.error("Could not load expired passes"));
  }

  async function renew(p: ExpiredPass) {
    setBusy(p.order_id);
    try {
      const { data } = await api.post(`/exit-pass/${p.order_id}/renew`);
      setRenewed({ table: p.table_label ?? "No table", code: data.short_code });
    } catch (err: unknown) {
      toast.error(
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ??
          "Could not renew that pass",
      );
    } finally {
      setBusy(null);
      load();
    }
  }

  return (
    <div className="pt-4">
      <button
        onClick={() => {
          if (!open) load();
          setRenewed(null);
          setOpen(!open);
        }}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-1 py-2 text-sm font-semibold"
        style={{ color: "var(--text-soft)" }}
      >
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        Renew an expired exit pass
      </button>

      {open && renewed && (
        <div
          role="status"
          className="rounded-2xl p-4 mt-2 text-center"
          style={{ background: "rgba(0,212,180,0.06)", border: "1px solid rgba(0,212,180,0.4)" }}
        >
          <p className="text-sm" style={{ color: "var(--text-soft)" }}>
            New code for {renewed.table}
          </p>
          <p
            className="font-display text-2xl font-bold mt-1"
            style={{ color: "var(--teal)", letterSpacing: "0.2em" }}
          >
            {renewed.code}
          </p>
          <p className="text-xs mt-1" style={{ color: "var(--text-soft)" }}>
            It is also on their phone, if they ordered from it
          </p>
        </div>
      )}

      {open && passes?.length === 0 && (
        <p className="text-sm px-1 py-2" style={{ color: "var(--text-soft)" }}>
          No expired passes tonight
        </p>
      )}

      {open &&
        passes?.map((p) => (
          <div
            key={p.order_id}
            className="rounded-2xl p-4 mt-2 flex items-center justify-between gap-3"
            style={{ background: "#111827", border: "1px solid #1E2D42" }}
          >
            <div className="min-w-0">
              <p className="font-semibold text-sm truncate" style={{ color: "var(--text)" }}>
                {p.table_label ?? "No table"}
              </p>
              <p className="text-xs mt-0.5" style={{ color: "var(--text-soft)" }}>
                Paid {formatNGN(p.amount)} · expired {timeAgo(p.expired_at)}
              </p>
            </div>
            <button
              onClick={() => renew(p)}
              disabled={busy !== null}
              className="btn-outline flex-shrink-0 text-sm px-4 py-2"
            >
              {busy === p.order_id ? "Renewing…" : "Renew"}
            </button>
          </div>
        ))}
    </div>
  );
}
