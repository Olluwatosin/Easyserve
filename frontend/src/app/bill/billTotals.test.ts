import { act, createElement, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The bill added up every round of the visit, paid or not. A guest who had
// settled one round and ordered another was shown both as the amount to pay,
// and the split between friends divided that same wrong figure.

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/publicApi", () => ({ publicApi: { get, post } }));
vi.mock("@/lib/ws", () => ({ useReconnectingWS: vi.fn() }));

import { formatNGN } from "@/lib/utils";
import BillPage from "./[session_token]/page";

const item = (name: string, price: number, status = "delivered") => ({
  id: name,
  name,
  price,
  quantity: 1,
  status,
  item_type: "drink",
});
const round = (id: string, status: string, amount: number, items = [item(`Drink ${id}`, amount)]) => ({
  id,
  status,
  total_amount: amount,
  service_charge: amount * 0.1,
  vat_amount: 0,
  grand_total: amount * 1.1,
  items,
  created_at: new Date().toISOString(),
});

let root: Root;
let host: HTMLDivElement;

async function open(orders: unknown[]) {
  get.mockImplementation(async (url: string) => {
    if (url.startsWith("/customer/orders/")) return { data: orders };
    if (url.startsWith("/customer/pay-options/")) return { data: { online: true, mode: "live" } };
    throw new Error("no exit pass");
  });
  await act(async () => {
    root.render(
      createElement(
        Suspense,
        { fallback: null },
        createElement(BillPage, { params: Promise.resolve({ session_token: "s1" }) }),
      ),
    );
  });
}

const text = () => host.textContent ?? "";
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  post.mockReset().mockReturnValue(new Promise(() => {}));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("what a guest is asked to pay", () => {
  it("leaves out a round that is already paid", async () => {
    await open([round("1", "paid", 5000), round("2", "fully_served", 2000)]);

    expect(text()).toContain(`Already paid−${formatNGN(5500)}`);
    expect(text()).toContain(`Left to pay${formatNGN(2200)}`);

    await act(async () => button("+")!.click());
    expect(text()).toContain(`${formatNGN(1100)} each`);

    await act(async () => button(`Pay ${formatNGN(2200)} online`)!.click());
    expect(post).toHaveBeenCalledWith("/customer/pay/s1", { order_ids: ["2"] });
  });

  it("shows a plain total when nothing has been paid", async () => {
    await open([round("1", "fully_served", 5000)]);

    expect(text()).toContain(`Total${formatNGN(5500)}`);
    expect(text()).not.toContain("Already paid");
  });

  it("pays every unpaid round online at once", async () => {
    await open([round("1", "fully_served", 5000), round("2", "open", 2000)]);

    expect(text()).toContain(`Total${formatNGN(7700)}`);
    await act(async () => button(`Pay ${formatNGN(7700)} online`)!.click());
    expect(post).toHaveBeenCalledWith("/customer/pay/s1", { order_ids: ["1", "2"] });
    expect(button("Pay only my orders")).toBeUndefined(); // They are all theirs.
  });

  it("asks for nothing once everything is paid", async () => {
    await open([round("1", "paid", 5000), round("2", "paid", 2000)]);

    expect(text()).toContain(`Total paid${formatNGN(7700)}`);
    expect(button("Pay")).toBeUndefined();
    expect(text()).not.toContain("Split between");
  });

  it("does not hold a settled bill open over a round that was voided", async () => {
    await open([round("1", "paid", 5000), round("2", "open", 0, [item("Voided Gin", 9000, "cancelled")])]);

    expect(text()).toContain("Your Night, Settled");
    expect(button("Pay")).toBeUndefined();
  });

  it("leaves voided items out of the WhatsApp receipt", async () => {
    const openWindow = vi.fn();
    vi.stubGlobal("open", openWindow);
    await open([round("1", "fully_served", 5000, [item("Gin", 5000), item("Voided Rum", 9000, "cancelled")])]);

    await act(async () => button("Send receipt")!.click());

    const sent = decodeURIComponent(openWindow.mock.calls[0][0]);
    expect(sent).toContain("Gin");
    expect(sent).not.toContain("Voided Rum");
  });

  it("asks only for the rest after an online payment that was too small", async () => {
    await open([{ ...round("1", "fully_served", 5000), amount_received: 3000 }]);

    expect(text()).toContain(`We received ${formatNGN(3000)} online`);
    expect(text()).toContain(`Left to pay${formatNGN(2500)}`);
    expect(button(`Pay ${formatNGN(2500)} online`)).toBeTruthy();
  });
});
