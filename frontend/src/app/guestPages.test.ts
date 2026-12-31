import { act, createElement, Suspense, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The two pages a guest reaches from a QR code. Next hands a page its route
// params as a Promise; reading them synchronously gives `undefined`, which
// lint, types and the build all let through while every scan fails. So these
// open the page the way Next does and look at what it asks the API for.

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock("@/lib/publicApi", () => ({ publicApi: { get, post } }));
vi.mock("@/lib/ws", () => ({ useReconnectingWS: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import BillPage from "./bill/[session_token]/page";
import CustomerMenuPage from "./table/[qr_token]/page";

let root: Root;
let host: HTMLDivElement;

async function open<P extends object>(
  Page: ComponentType<{ params: Promise<P> }>,
  params: P,
) {
  await act(async () => {
    root.render(
      createElement(
        Suspense,
        { fallback: null },
        createElement(Page, { params: Promise.resolve(params) }),
      ),
    );
  });
}

const requested = () => get.mock.calls.map(([url]) => String(url));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "WebSocket",
    class {
      close() {}
    },
  );
  localStorage.clear();
  get.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("guest pages opened from a link", () => {
  it("asks for the menu of the table that was scanned", async () => {
    get.mockResolvedValue({
      data: {
        venue_name: "Test Lounge",
        table_label: "Table 7",
        categories: [],
        active_promos: [],
      },
    });

    await open(CustomerMenuPage, { qr_token: "qr-7" });

    expect(requested()).toHaveLength(1);
    expect(requested()[0]).toMatch(/^\/customer\/menu\/qr-7\?session_token=.+/);
    expect(host.textContent).toContain("Table 7");
  });

  it("asks for the bill of the session in the link", async () => {
    get.mockImplementation(async (url: string) => {
      if (url.startsWith("/customer/orders/")) return { data: [] };
      if (url.startsWith("/customer/pay-options/")) return { data: { online: false } };
      throw new Error("no exit pass yet");
    });

    await open(BillPage, { session_token: "sess-1" });

    expect(requested().sort()).toEqual([
      "/customer/exit-pass/sess-1",
      "/customer/open-bills/sess-1",
      "/customer/orders/sess-1",
      "/customer/pay-options/sess-1",
    ]);
    expect(host.textContent).toContain("Your Bill");
  });
});

describe("a table with a bill already open", () => {
  const button = (text: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  const bill = { bill_id: "b1", started_at: new Date().toISOString(), items: 2 };
  const menu = (extra = {}) => ({
    data: { venue_name: "Test Lounge", table_label: "Table 7", categories: [], active_promos: [], open_bills: [bill], ...extra },
  });

  beforeEach(() => {
    post.mockReset().mockResolvedValue({ data: null });
  });

  it("asks before putting a guest on it", async () => {
    get.mockResolvedValue(menu());
    await open(CustomerMenuPage, { qr_token: "qr-7" });
    expect(post).not.toHaveBeenCalled();

    get.mockResolvedValue(menu({ open_bills: [] }));
    await act(async () => button("Join their bill")!.click());

    expect(post).toHaveBeenCalledWith("/customer/bills/qr-7/join", {
      session_token: expect.any(String),
      bill_id: "b1",
    });
    expect(button("Join their bill")).toBeUndefined();
  });

  it("does not ask again after being told no", async () => {
    get.mockResolvedValue(menu());
    await open(CustomerMenuPage, { qr_token: "qr-7" });
    await act(async () => button("Keep mine separate")!.click());
    expect(button("Join their bill")).toBeUndefined();

    await act(async () => root.unmount());
    root = createRoot(host);
    await open(CustomerMenuPage, { qr_token: "qr-7" });
    expect(host.textContent).toContain("Table 7");
    expect(button("Join their bill")).toBeUndefined();
  });

  it("lets a guest pay for everybody or only for themselves", async () => {
    const order = (id: string, placed_by: string, grand_total: number) => ({
      id, placed_by, grand_total, status: "open", total_amount: grand_total, service_charge: 0,
      vat_amount: 0, items: [], created_at: new Date().toISOString(),
    });
    get.mockImplementation(async (url: string) => {
      if (url.startsWith("/customer/orders/"))
        return { data: [order("a", "guest", 7000), order("b", "you", 3000)] };
      if (url.startsWith("/customer/pay-options/")) return { data: { online: true, mode: "live" } };
      throw new Error("nothing there");
    });
    // Refused, so the page is not left and the other button can be tried.
    post.mockImplementation(async () => {
      throw { response: { data: { detail: "Try again" } } };
    });
    await open(BillPage, { session_token: "sess-1" });
    expect(host.textContent).toContain("Somebody at your table");

    await act(async () => button("Pay ₦10,000 online")!.click());
    await act(async () => button("Pay only my orders")!.click());

    expect(post.mock.calls.map(([, body]) => body)).toEqual([
      { order_ids: ["a", "b"] },
      { order_ids: ["b"] },
    ]);
  });
});
