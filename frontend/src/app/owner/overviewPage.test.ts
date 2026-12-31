// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { get, patch, channel } = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  channel: {} as { onOrders: () => void; onAlerts: () => void },
}));
vi.mock("@/lib/api", () => ({ api: { get, patch } }));
vi.mock("react-hot-toast", () => ({ default: { error: vi.fn() } }));
vi.mock("@/stores/auth", () => ({
  useAuthStore: () => ({ user: { full_name: "Test Owner", venue_id: "v" } }),
}));
vi.mock("@/lib/venueChannel", () => ({
  useVenueChannel: (_: unknown, h: typeof channel) => Object.assign(channel, h),
}));

import { formatNGN } from "@/lib/utils";
import OwnerOverviewPage from "./page";

const now = new Date().toISOString();
const order = (id: string, table: string, status: string, grand_total: number, extra = {}) => ({
  id, table_id: table, table_label: `Table ${table}`, status, grand_total, items: [], created_at: now, ...extra,
});
const quiet: Record<string, unknown> = {
  "/analytics/tonight": { today_revenue: 0, total_orders: 0, tables_served: 0, avg_order_value: 0, top_items: [] },
  "/analytics/shift-report": { voids: [], voided_value: 0, unverified_count: 0, unverified_value: 0 },
  "/analytics/inventory": [],
  "/orders": [],
  "/alerts": [],
  "/tables": [{ id: "4", label: "Table 4" }],
  "/venues/me": { name: "Test Lounge" },
};
let answers: Record<string, unknown>;
let root: Root;
let host: HTMLDivElement;
const text = () => host.textContent ?? "";
const button = (t: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(t))!;
const render = () => act(async () => root.render(createElement(OwnerOverviewPage)));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  answers = { ...quiet };
  get.mockReset().mockImplementation((url: string) =>
    answers[url] instanceof Error ? Promise.reject(answers[url]) : Promise.resolve({ data: answers[url] }),
  );
  patch.mockReset().mockResolvedValue({ data: {} });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("what needs the owner", () => {
  it("says so when nothing does", async () => {
    await render();
    expect(text()).toContain("Nothing right now");
  });

  it("never says so when a check failed", async () => {
    answers["/analytics/shift-report"] = new Error("offline");
    await render();
    expect(text()).not.toContain("Nothing right now");
    expect(text()).toContain("Some of this could not be loaded");

    answers = { ...quiet };
    await act(async () => button("Try again").click());
    expect(text()).toContain("Nothing right now");
  });

  it("counts what is still owed, not what was billed", async () => {
    answers["/orders"] = [
      order("a", "1", "fully_served", 10000, { amount_received: 4000 }),
      order("b", "2", "open", 3000),
      order("c", "3", "paid", 9000),
    ];
    await render();
    expect(text()).toContain(`${formatNGN(9000)} still to come from 2 open tables`);
    expect(text()).toContain("1 table served but not paid");
    expect(text()).toContain(`${formatNGN(6000)} to collect`);
  });

  it("lists transfers, cancellations and stock", async () => {
    answers["/analytics/shift-report"] = { voids: [{}, {}], voided_value: 5000, unverified_count: 1, unverified_value: 8000 };
    answers["/analytics/inventory"] = [{ item_id: "i", name: "Test Gin", stock_quantity: 0, is_out: true }];
    await render();
    expect(text()).toContain("1 transfer to check with your bank");
    expect(text()).toContain("2 items cancelled tonight");
    expect(text()).toContain("Test Gin (out)");
  });

  it("lets the owner close a guest call", async () => {
    answers["/alerts"] = [
      { id: "x", table_id: "4", type: "request_payment", status: "pending", created_at: now },
      { id: "y", table_id: "4", type: "urgent", status: "resolved", created_at: now },
    ];
    await render();
    expect(text()).toContain("Table 4 wants to pay");
    expect(text()).not.toContain("urgently");

    await act(async () => button("Mark done").click());
    expect(patch).toHaveBeenCalledWith("/alerts/x/resolve");
    expect(text()).toContain("Nothing right now");
  });

  it("reloads once for a burst of order events", async () => {
    await render();
    vi.useFakeTimers();
    get.mockClear();
    for (let i = 0; i < 5; i++) channel.onOrders();
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(get.mock.calls.filter(([u]) => u === "/orders")).toHaveLength(1);
  });
});
