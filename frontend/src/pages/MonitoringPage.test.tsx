// @vitest-environment jsdom
// The Monitoring page in a DOM (jsdom, this file only): the Reset window button is shown to
// administrators only, asks before acting, calls POST /monitoring/drift/reset and reloads
// the report; a refused request shows its message in the page. The API is a stubbed fetch.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DriftReport, Role, User } from "../services/api";
import { AuthProvider } from "../services/auth";
import MonitoringPage from "./MonitoringPage";

const REPORT: DriftReport = {
  status: "drift",
  window_size: 200,
  window_max: 200,
  photos_seen: 225,
  drifted: ["brightness"],
  features: [],
  thresholds: { ks_alpha: 0.01, psi_drift: 0.25, min_samples: 30 },
  reference: { photos: 600 },
};
const EMPTIED: DriftReport = { ...REPORT, status: "insufficient", window_size: 0, drifted: [] };

function account(role: Role): User {
  return {
    id: role === "admin" ? 1 : 2,
    email: `${role}@example.org`,
    full_name: role === "admin" ? "Ada Admin" : "Max Member",
    role,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    last_login_at: null,
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Api {
  /** The signed-in account, or null for an anonymous visitor (GET /api/auth/me: 401). */
  user: User | null;
  /** The answer of POST /monitoring/drift/reset. */
  reset: () => Response | Promise<Response>;
}

let api: Api;
let reportAfterReset = false;
const calls: string[] = [];

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const call = `${init?.method ?? "GET"} ${url.pathname}`;
  calls.push(call);
  switch (call) {
    case "GET /api/auth/me":
      return api.user ? json(200, api.user) : json(401, { detail: "Not signed in." });
    case "GET /monitoring/drift":
      return json(200, reportAfterReset ? EMPTIED : REPORT);
    case "POST /monitoring/drift/reset": {
      const answer = await api.reset();
      if (answer.status === 204) reportAfterReset = true;
      return answer;
    }
    default:
      return json(404, { detail: `unexpected ${call}` });
  }
});

beforeAll(() => {
  // jsdom has <dialog> but not its modal methods: open and close it like a browser would.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});

beforeEach(() => {
  api = { user: null, reset: () => new Response(null, { status: 204 }) };
  reportAfterReset = false;
  calls.length = 0;
  vi.stubGlobal("fetch", fetchStub);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Render the page for this visitor and wait until the report is on screen. */
async function openPage(user: User | null) {
  api.user = user;
  render(
    <AuthProvider>
      <MonitoringPage />
    </AuthProvider>,
  );
  await screen.findByText("200 / 200");
  await waitFor(() => expect(calls).toContain("GET /api/auth/me"));
}

const resetButton = () => screen.queryByRole("button", { name: "Reset window" });
const resets = () => calls.filter((call) => call === "POST /monitoring/drift/reset").length;
const reports = () => calls.filter((call) => call === "GET /monitoring/drift").length;

describe("Reset window button", () => {
  it("is not shown to an anonymous visitor", async () => {
    await openPage(null);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(resetButton()).toBeNull();
  });

  it("is not shown to a member", async () => {
    await openPage(account("user"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy());
    expect(resetButton()).toBeNull();
  });

  it("is shown to an administrator, next to Refresh", async () => {
    await openPage(account("admin"));
    const button = await screen.findByRole("button", { name: "Reset window" });
    expect(button.parentElement).toBe(screen.getByRole("button", { name: "Refresh" }).parentElement);
  });

  it("resets the window once confirmed, then reloads the report", async () => {
    const click = userEvent.setup();
    await openPage(account("admin"));
    await click.click(await screen.findByRole("button", { name: "Reset window" }));

    const dialog = screen.getByRole("dialog", { name: "Reset the drift window?" });
    expect(resets()).toBe(0); // opening the confirmation sends nothing
    const before = reports();
    await click.click(within(dialog).getByRole("button", { name: "Reset window" }));

    expect(await screen.findByText("Drift window reset: it starts again from 0 photos.")).toBeTruthy();
    expect(resets()).toBe(1);
    await screen.findByText("0 / 200");
    expect(reports()).toBe(before + 1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sends nothing when the confirmation is cancelled", async () => {
    const click = userEvent.setup();
    await openPage(account("admin"));
    await click.click(await screen.findByRole("button", { name: "Reset window" }));
    await click.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(resets()).toBe(0);
    expect(screen.getByText("200 / 200")).toBeTruthy();
  });

  it("shows a refused reset (403) in the page and keeps it working", async () => {
    const click = userEvent.setup();
    api.reset = () => json(403, { detail: "Administrators only." });
    await openPage(account("admin"));
    await click.click(await screen.findByRole("button", { name: "Reset window" }));
    const dialog = screen.getByRole("dialog");
    await click.click(within(dialog).getByRole("button", { name: "Reset window" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe("The window was not reset: Administrators only.");
    expect(resets()).toBe(1);
    // the button can be pressed again, and the report is still there
    expect(within(dialog).getByRole("button", { name: "Reset window" }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByText("200 / 200")).toBeTruthy();
    expect(screen.queryByText("Drift window reset: it starts again from 0 photos.")).toBeNull();
  });

  it("shows an unreachable API the same way", async () => {
    const click = userEvent.setup();
    api.reset = () => {
      throw new TypeError("Failed to fetch");
    };
    await openPage(account("admin"));
    await click.click(await screen.findByRole("button", { name: "Reset window" }));
    const dialog = screen.getByRole("dialog");
    await click.click(within(dialog).getByRole("button", { name: "Reset window" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toMatch(/^The window was not reset: /);
    expect(screen.getByText("200 / 200")).toBeTruthy();
  });

  it("disables the button and shows a spinner while the request runs", async () => {
    const click = userEvent.setup();
    let answer: (response: Response) => void = () => undefined;
    api.reset = () => new Promise<Response>((resolve) => (answer = resolve));
    await openPage(account("admin"));
    await click.click(await screen.findByRole("button", { name: "Reset window" }));
    const dialog = screen.getByRole("dialog");
    await click.click(within(dialog).getByRole("button", { name: "Reset window" }));

    const busy = within(dialog).getByRole("button", { name: "Please wait…" });
    expect(busy.hasAttribute("disabled")).toBe(true);
    expect(busy.querySelector(".btn-spinner")).not.toBeNull();

    answer(new Response(null, { status: 204 }));
    expect(await screen.findByText("Drift window reset: it starts again from 0 photos.")).toBeTruthy();
  });
});
