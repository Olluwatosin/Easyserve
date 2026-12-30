import "fake-indexeddb/auto";

import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const error = vi.hoisted(() => vi.fn());
vi.mock("react-hot-toast", () => ({ default: { error } }));

import { clearQueue, enqueue, listPending } from "./offline";
import { useOffline, type OfflineState } from "./useOffline";

// A saved order was promised to the guest. If the server refuses it when the
// network returns, somebody has to be told, or they sit waiting for it.

function Probe({ onReady }: { onReady: (state: OfflineState) => void }) {
  const state = useOffline();
  useEffect(() => onReady(state));
  return null;
}

async function replayWith(response: Response) {
  Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
  vi.stubGlobal("fetch", vi.fn(async () => response));
  const root = createRoot(document.createElement("div"));
  let state!: OfflineState;
  const onReady = (s: OfflineState) => {
    state = s;
  };
  await act(async () => root.render(createElement(Probe, { onReady })));
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  await act(async () => state.flushNow());
  await act(async () => root.unmount());
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  error.mockReset();
  await clearQueue();
  await enqueue({ id: "r1", method: "POST", url: "/orders", body: {}, kind: "order", label: "Order for 2 items" });
});
afterEach(() => vi.unstubAllGlobals());

it("tells the guest when a saved order is refused, and why", async () => {
  await replayWith(Response.json({ detail: "Test Gin is not available right now." }, { status: 409 }));

  expect(error).toHaveBeenCalledTimes(1);
  expect(error.mock.calls[0][0]).toBe(
    "Not sent: Order for 2 items. Test Gin is not available right now.",
  );
  expect(await listPending()).toHaveLength(0);
});

it("says nothing when the saved order goes through", async () => {
  await replayWith(Response.json({}, { status: 200 }));

  expect(error).not.toHaveBeenCalled();
  expect(await listPending()).toHaveLength(0);
});

it("does not call a busy server a refusal, and keeps the order", async () => {
  await replayWith(Response.json({ error: "Rate limit exceeded" }, { status: 429 }));

  expect(error).not.toHaveBeenCalled();
  expect(await listPending()).toHaveLength(1);
});
