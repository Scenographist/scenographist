import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import type { AppCategory, Connector } from "@/components/connect/catalogue";
import AppsPage, { AppsView } from "./apps";

const app = (id: string, name: string, categories: AppCategory[], availability: Connector["availability"] = "available"): Connector => ({
  id, name, categories, availability, group: "venue", direction: "in", mode: "files", data: `${name} data`,
});
const CATALOG = [app("plates", "Plate Reader", ["images"]), app("model", "Model Importer", ["cad"], "planned"), app("both", "Survey Kit", ["images", "cad"])];

beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => Response.json([]))));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(connectors?: Connector[]) {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(<QueryClientProvider client={client}>{connectors ? <AppsView connectors={connectors} /> : <AppsPage />}</QueryClientProvider>);
}
const search = () => screen.getByLabelText("Search apps") as HTMLInputElement;
const type = (value: string) => fireEvent.change(search(), { target: { value } });
const listed = () => screen.queryAllByTestId(/^connector-/).map((e) => e.dataset.testid);
const count = () => screen.getByTestId("apps-count").textContent;
function choose(category: string) {
  fireEvent.click(screen.getByTestId("apps-filters-open"));
  fireEvent.click(screen.getByRole("radio", { name: new RegExp(`^${category}`) }));
  fireEvent.click(screen.getByTestId("apps-filters-apply"));
}

it("finds an app whatever the case and says how many match", () => {
  mount(CATALOG);
  expect(count()).toBe("3 apps");
  type("  mODEL imp ");
  expect(listed()).toEqual(["connector-model"]);
  expect(count()).toBe("1 of 3 apps shown");
  expect(screen.getByText("Not available yet")).toBeTruthy(); // finding it does not enable it
  expect(screen.getByRole("status").id).toBe("apps-count");
});

it("applies the category and the search together", () => {
  mount(CATALOG);
  choose("3D & CAD");
  expect(listed()).toEqual(["connector-model", "connector-both"]);
  type("survey");
  expect(listed()).toEqual(["connector-both"]);
  type("plate");
  expect(listed()).toEqual([]);
  expect(screen.getByTestId("apps-no-match").textContent).toContain("No apps match “plate” in 3D & CAD.");
});

it("names an unmatched search, and Clear restores the list and the focus", () => {
  mount(CATALOG);
  type("zz-no-such-app");
  expect(count()).toBe("0 of 3 apps shown");
  expect(screen.getByTestId("apps-no-match").textContent).toContain("“zz-no-such-app”");
  expect(screen.getByTestId("featured-integration")).toBeTruthy();
  expect(screen.getByTestId("connections")).toBeTruthy(); // tokens stay revocable
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(search().value).toBe("");
  expect(document.activeElement).toBe(search());
  expect(listed()).toHaveLength(3);
  expect(screen.queryByTestId("apps-no-match")).toBeNull();
});

it("says so when no app exists, without a pointless Clear", () => {
  mount([]);
  expect(screen.getByTestId("apps-no-match").textContent).toBe("No apps are available yet.");
  expect(screen.queryByRole("button", { name: /Clear/ })).toBeNull();
});

it("searches the real catalogue", () => {
  mount();
  type("SPECKLE");
  expect(listed()).toEqual(["connector-speckle"]);
  type("");
  choose("Videos");
  expect(screen.getByTestId("apps-no-match").textContent).toContain("No apps match in Videos.");
  fireEvent.click(screen.getByRole("button", { name: "Show all categories" }));
  expect(listed()).toHaveLength(12);
});
