import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The cashier page used to add up the items itself. That missed service charge
// and VAT, so the API refused every payment at a venue that charges them, and
// it counted voided drinks, so guests were asked for too much.

const { get, post, channel } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  channel: { onOrders: () => {} },
}));

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));
vi.mock("react-hot-toast", () => ({ default: toast }));
vi.mock("@/lib/api", () => ({ api: { get, post } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/components/AuthGuard", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/lib/venueChannel", () => ({
  useVenueChannel: (_venue: unknown, handlers: { onOrders: () => void }) => {
    channel.onOrders = handlers.onOrders;
  },
}));

import { formatNGN } from "@/lib/utils";
import CashierPage from "./page";

const item = (id: string, name: string, price: number, status = "delivered") => ({
  id,
  name,
  price,
  quantity: 1,
  status,
});

// ₦10,000 of drinks, plus a voided ₦5,000 one, with 10% service and 7.5% VAT.
const table1 = {
  id: "o1",
  status: "fully_served",
  table_label: "Table 1",
  total_amount: 10000,
  service_charge: 1000,
  vat_amount: 825,
  grand_total: 11825,
  items: [item("a", "Test Gin", 10000), item("b", "Voided Rum", 5000, "cancelled")],
  created_at: new Date().toISOString(),
};
const table2 = {
  ...table1,
  id: "o2",
  table_label: "Table 2",
  total_amount: 2000,
  service_charge: 0,
  vat_amount: 0,
  grand_total: 2000,
  items: [item("c", "Test Lager", 2000)],
};

let root: Root;
let host: HTMLDivElement;

const button = (text: string) => {
  const found = [...host.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text),
  );
  if (!found) throw new Error(`no button "${text}"`);
  return found;
};
const click = (el: HTMLElement) => act(async () => el.click());
const cashTick = () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("scrollTo", vi.fn());
  get.mockReset().mockResolvedValue({ data: [table1, table2] });
  post.mockReset().mockResolvedValue({ data: {} });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(CashierPage)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("cashier payments", () => {
  it("takes cash for the full amount, with service charge and VAT", async () => {
    await click(button("Table 1"));
    await click(cashTick());
    await click(button("Confirm"));

    expect(post).toHaveBeenCalledWith("/payments/cash", {
      order_id: "o1",
      amount: 11825,
      cash_confirmed: true,
    });
  });

  it("takes a card payment for the same amount", async () => {
    await click(button("Table 1"));
    await click(button("Card"));
    await click(button("Confirm"));

    expect(post).toHaveBeenCalledWith(
      "/payments",
      expect.objectContaining({ order_id: "o1", amount: 11825, method: "card" }),
    );
  });

  it("shows the charges and leaves voided items off the bill", async () => {
    expect(button("Table 1").textContent).toContain(formatNGN(11825));
    expect(button("Table 1").textContent).toContain("1 item ");

    await click(button("Table 1"));

    expect(host.textContent).toContain(formatNGN(1000));
    expect(host.textContent).toContain(formatNGN(825));
    expect(host.textContent).not.toContain("Voided Rum");
  });

  it("does not carry a cash tick over to another table", async () => {
    await click(button("Table 1"));
    await click(cashTick());
    expect(cashTick().checked).toBe(true);

    await click(button("Table 2"));

    expect(cashTick().checked).toBe(false);
    expect(button("Confirm").disabled).toBe(true);
  });

  it("starts each table on cash, and names the method on the button", async () => {
    await click(button("Table 1"));
    await click(button("Card"));
    expect(button("Confirm").textContent).toBe(`Confirm card · ${formatNGN(11825)}`);

    await click(button("Table 2"));

    expect(button("Confirm").textContent).toBe(`Confirm cash · ${formatNGN(2000)}`);
    expect(button("Confirm").disabled).toBe(true);
  });

  it("follows the bill when the table orders more, and asks for the cash again", async () => {
    await click(button("Table 1"));
    await click(cashTick());

    get.mockResolvedValue({
      data: [{ ...table1, total_amount: 20000, service_charge: 2000, vat_amount: 1650, grand_total: 23650 }, table2],
    });
    await act(async () => channel.onOrders());

    expect(button("Confirm").textContent).toContain(formatNGN(23650));
    expect(cashTick().checked).toBe(false);
  });

  it("asks only for the rest after an online payment that was too small", async () => {
    get.mockResolvedValue({ data: [{ ...table1, amount_received: 10000 }, table2] });
    await act(async () => channel.onOrders());

    expect(button("Table 1").textContent).toContain(formatNGN(1825));
    await click(button("Table 1"));
    expect(host.textContent).toContain("Already paid online");
    await click(cashTick());
    await click(button("Confirm"));

    expect(post).toHaveBeenCalledWith("/payments/cash", {
      order_id: "o1",
      amount: 1825,
      cash_confirmed: true,
    });
  });
});

describe("a bill shared by several phones", () => {
  const ada = { ...table1, bill_id: "b1" };
  const bayo = {
    ...table2, id: "o3", bill_id: "b1", table_label: "Table 1", order_source: "walk_in",
    created_at: new Date(Date.now() + 60_000).toISOString(),
  };
  const include = (id: string) => host.querySelector<HTMLInputElement>(`input[data-order=${id}]`)!;
  const tickCash = () => click([...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].at(-1)!);
  const queueHas = async (...orders: object[]) => {
    get.mockResolvedValue({ data: orders });
    await act(async () => channel.onOrders());
  };

  it("is one row, and one payment settles all of it", async () => {
    await queueHas(ada, bayo);
    expect([...host.querySelectorAll("button")].filter((b) => b.textContent?.includes("Table 1"))).toHaveLength(1);
    expect(button("Table 1").textContent).toContain(formatNGN(13825));

    await click(button("Table 1"));
    await tickCash();
    await click(button("Confirm"));

    expect(post).toHaveBeenCalledWith("/payments/cash", {
      order_ids: ["o1", "o3"], amount: 13825, cash_confirmed: true,
    });
  });

  it("can take one guest's part, and asks for the cash again", async () => {
    await queueHas(ada, bayo);
    await click(button("Table 1"));
    await tickCash();
    await click(include("o1"));
    expect(button("Confirm").disabled).toBe(true);
    await tickCash();
    await click(button("Confirm"));

    expect(post).toHaveBeenCalledWith("/payments/cash", {
      order_id: "o3", amount: 2000, cash_confirmed: true,
    });
  });

  it("cannot be confirmed with nothing chosen", async () => {
    await queueHas(ada, bayo);
    await click(button("Table 1"));
    await click(button("Card"));
    await click(include("o1"));
    await click(include("o3"));
    expect(button("Confirm").disabled).toBe(true);
  });

  it("waits until everything on it has been served", async () => {
    await queueHas(ada, { ...bayo, status: "open" });
    expect(host.textContent).toContain("Still being served (1)");
    expect(host.textContent).not.toContain("Ready to pay");
  });

  it("stays open when two bills are put together", async () => {
    toast.mockReset();
    await queueHas(ada, { ...bayo, bill_id: "b2" });
    await click(button("Table 1"));
    await queueHas({ ...ada, bill_id: "b2" }, { ...bayo, bill_id: "b2" });

    expect(toast).not.toHaveBeenCalled();
    expect(button("Confirm").textContent).toContain(formatNGN(13825));
  });
});

describe("on a phone, where a bill fills the screen", () => {
  const goneBack = () =>
    act(async () => {
      await new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true });
        window.history.back();
      });
    });

  it("names the table whose bill is open", async () => {
    await click(button("Table 2"));
    expect(host.querySelector("h1")?.textContent).toBe("Table 2");
  });

  it("closes the bill, not the page, when Back is pressed", async () => {
    await click(button("Table 1"));
    await click(button("Table 2")); // switching is still one step back

    await goneBack();

    expect(host.querySelector("h1")).toBeNull();
    expect(button("Table 1")).toBeTruthy();
  });

  it("says why a bill disappeared when somebody else took the payment", async () => {
    toast.mockReset();
    await click(button("Table 1"));

    get.mockResolvedValue({ data: [table2] });
    await act(async () => channel.onOrders());

    expect(toast).toHaveBeenCalledWith("That bill has just been paid or closed", expect.anything());
    expect(host.querySelector("h1")).toBeNull();
  });

  it("does not say that about the cashier's own payment", async () => {
    toast.mockReset();
    await click(button("Table 1"));
    await click(cashTick());
    // The live update can beat the reply to the payment itself.
    post.mockImplementation(async () => {
      get.mockResolvedValue({ data: [table2] });
      channel.onOrders();
      await Promise.resolve();
      return { data: {} };
    });
    await click(button("Confirm"));

    expect(toast).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Payment Recorded");
  });
});
