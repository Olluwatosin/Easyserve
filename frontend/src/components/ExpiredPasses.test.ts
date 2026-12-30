import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { get, post, error } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: { get, post } }));
vi.mock("react-hot-toast", () => ({ default: { error } }));

import ExpiredPasses from "./ExpiredPasses";

const pass = {
  order_id: "o1",
  table_label: "VIP 1",
  amount: 2500,
  expired_at: new Date().toISOString(),
};

let root: Root;
let host: HTMLDivElement;
const press = (text: string) =>
  act(async () =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === text)!.click(),
  );

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  get.mockReset().mockResolvedValueOnce({ data: [pass] }).mockResolvedValue({ data: [] });
  post.mockReset();
  error.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(ExpiredPasses)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("renews a pass and shows the new code", async () => {
  post.mockResolvedValue({ data: { short_code: "ABC234" } });
  expect(get).not.toHaveBeenCalled();

  await press("Renew an expired exit pass");
  expect(host.textContent).toContain("VIP 1");
  await press("Renew");

  expect(post).toHaveBeenCalledWith("/exit-pass/o1/renew");
  expect(host.textContent).toContain("ABC234");
  expect(host.textContent).toContain("No expired passes tonight");
});

it("says why a pass cannot be renewed", async () => {
  const detail = "This guest still owes ₦2,500 for a later round";
  post.mockRejectedValue({ response: { data: { detail } } });

  await press("Renew an expired exit pass");
  await press("Renew");

  expect(error).toHaveBeenCalledWith(detail);
});
