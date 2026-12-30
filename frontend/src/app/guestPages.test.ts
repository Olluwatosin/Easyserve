import { act, createElement, Suspense, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The two pages a guest reaches from a QR code. Next hands a page its route
// params as a Promise; reading them synchronously gives `undefined`, which
// lint, types and the build all let through while every scan fails. So these
// open the page the way Next does and look at what it asks the API for.

const get = vi.hoisted(() => vi.fn());

vi.mock("@/lib/publicApi", () => ({ publicApi: { get, post: vi.fn() } }));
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
      "/customer/orders/sess-1",
      "/customer/pay-options/sess-1",
    ]);
    expect(host.textContent).toContain("Your Bill");
  });
});
