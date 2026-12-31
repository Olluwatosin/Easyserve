// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { replace, fetchMe, state } = vi.hoisted(() => ({
  replace: vi.fn(),
  fetchMe: vi.fn(),
  state: { user: null as null | { role: string } },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/stores/auth", () => ({
  useAuthStore: Object.assign(() => ({ user: state.user, fetchMe }), { getState: () => state }),
}));

import SignedInRedirect from "./SignedInRedirect";

let root: Root;
const render = () => act(async () => root.render(createElement(SignedInRedirect)));
const hidden = () => document.documentElement.hasAttribute("data-signed-in");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  replace.mockReset();
  fetchMe.mockReset().mockResolvedValue(undefined);
  state.user = null;
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("opening the homepage", () => {
  it("shows it to a visitor, even straight after somebody signed out", async () => {
    document.documentElement.setAttribute("data-signed-in", "");
    await render();
    expect(hidden()).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it("takes signed-in staff to their own screen", async () => {
    localStorage.setItem("access_token", "t");
    fetchMe.mockImplementation(async () => void (state.user = { role: "bartender" }));
    await render();
    expect(hidden()).toBe(true);
    expect(replace).toHaveBeenCalledWith("/bar");
  });

  it("falls back to sign-in when the account cannot be loaded", async () => {
    localStorage.setItem("access_token", "t");
    await render();
    expect(replace).toHaveBeenCalledWith("/login");
  });
});
