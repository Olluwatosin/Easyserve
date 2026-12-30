import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { post, toast } = vi.hoisted(() => ({
  post: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/api", () => ({ api: { post } }));
vi.mock("react-hot-toast", () => ({ default: toast }));

import RefundOrder from "./RefundOrder";

// Two ₦5,000 lines with 10% service charge.
const order = {
  id: "o1",
  total_amount: 10000,
  service_charge: 1000,
  vat_amount: 0,
  grand_total: 11000,
  amount_refunded: 0,
  items: [
    { id: "a", name: "Gin", quantity: 1, price: 5000, status: "delivered" },
    { id: "b", name: "Rum", quantity: 1, price: 5000, status: "pending" },
  ],
};

let root: Root;
let host: HTMLDivElement;
const onDone = vi.fn();

const render = (o = order) =>
  act(async () => root.render(createElement(RefundOrder, { order: o, onDone })));
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!;
const input = (type: string) => host.querySelector<HTMLInputElement>(`input[type=${type}]`)!;
const click = (el: HTMLElement) => act(async () => el.click());
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  post.mockReset().mockResolvedValue({ data: {} });
  toast.error.mockReset();
  onDone.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("recording a refund", () => {
  it("works out a line's share of the service charge, and says no money moves", async () => {
    await render();
    await click(button("Refund"));
    expect(host.textContent).toContain("This does not send any money");

    await click(host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[1]);
    expect(input("number").value).toBe("5500");
    expect(button("Record refund").disabled).toBe(true); // no reason yet
    await type(input("text"), "Ran out");
    await click(button("Record refund"));

    expect(post).toHaveBeenCalledWith("/payments/refunds", {
      id: expect.any(String),
      order_id: "o1",
      amount: 5500,
      method: "cash",
      reason: "Ran out",
      item_ids: ["b"],
    });
    expect(onDone).toHaveBeenCalled();
  });

  it("will not go above what is left to refund", async () => {
    await render({ ...order, amount_refunded: 8000 });
    await click(button("Refund"));
    await type(input("text"), "Ran out");
    await type(input("number"), "3001");
    expect(button("Record refund").disabled).toBe(true);
    await type(input("number"), "3000");
    expect(button("Record refund").disabled).toBe(false);
  });

  it("retries a lost connection as the same refund, and a refusal as a new one", async () => {
    await render();
    await click(button("Refund"));
    await type(input("text"), "Ran out");
    await type(input("number"), "100");

    post.mockRejectedValueOnce(new Error("network"));
    await click(button("Record refund"));
    post.mockRejectedValueOnce({ response: { data: { detail: "Too much" } } });
    await click(button("Record refund"));
    expect(toast.error).toHaveBeenLastCalledWith("Too much");
    await click(button("Record refund"));

    const [lost, refused, fresh] = post.mock.calls.map((c) => c[1].id);
    expect(refused).toBe(lost);
    expect(fresh).not.toBe(refused);
  });

  it("offers nothing once everything has gone back", async () => {
    await render({ ...order, amount_refunded: 11000 });
    expect(host.textContent).toBe("");
  });
});
