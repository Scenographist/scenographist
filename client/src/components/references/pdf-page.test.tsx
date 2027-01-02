import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MAX_PIXELS, PdfPage } from "./pdf-page";

type Size = { width: number; height: number };
const library = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ version: "1", GlobalWorkerOptions: {}, getDocument: library.getDocument }));

const region = { left: 0.1, top: 0.2, right: 0.6, bottom: 0.5 };
const destroy = vi.fn(async () => {}), cancel = vi.fn(), release = vi.fn();
/** A PDF of blank A4 pages; `draw` settles the drawing of a page, and `pictures` is what the library read of its pictures.
 * `shared` pictures are kept for the whole file, and `uses` names those a page draws. */
const pdf = (numPages: number, draw: (page: number) => Promise<void> = async () => {}, size: Size = { width: 595, height: 842 }, pictures: unknown[] = [{}],
  shared: [string, unknown][] = [], uses: (page: number) => string[] = () => []) => ({
  numPages,
  getPage: async (page: number) => ({
    rotate: 0,
    objs: pictures.map((data, i) => [`img_${i}`, data]),
    commonObjs: shared,
    getOperatorList: async () => ({ argsArray: [null, ...uses(page).map(id => [id])] }),
    cleanup: release,
    getViewport: ({ scale }: { scale: number }) => ({ width: size.width * scale, height: size.height * scale }),
    render: () => ({ promise: draw(page), cancel }),
    getTextContent: async () => ({ items: [{ str: "12.00" }] }),
  }),
});
const show = (promise: Promise<unknown>, page = 1) => {
  library.getDocument.mockReturnValue({ promise, destroy });
  return render(<PdfPage url="/api/projects/p/files/f" page={page} region={region} />);
};
const named = (name: string) => () => Promise.reject(Object.assign(new Error(), { name }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("asks only the app's own address for the file, fonts, maps and decoders", async () => {
  show(Promise.resolve(pdf(1)));
  await screen.findByText("Page 1 of 1.");
  const options = library.getDocument.mock.calls[0][0];
  expect(options).toMatchObject({ url: "/api/projects/p/files/f", stopAtErrors: true });
  for (const key of ["cMapUrl", "iccUrl", "standardFontDataUrl", "wasmUrl"]) expect(options[key]).toMatch(/^\/assets\/pdfjs-1\/\w+\/$/);
  expect(options.enableXfa).toBeUndefined();
});

it("marks the place only on its own page", async () => {
  show(Promise.resolve(pdf(3)), 2);
  await screen.findByText("Page 2 of 3.");
  expect(screen.getByTestId("source-mark").style.width).toBe("50%");
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(screen.queryByTestId("source-mark")).toBeNull();
  await screen.findByText("Page 3 of 3. The marked place is on page 2.");
  // The end is said without `disabled`, which would drop keyboard focus.
  const next = screen.getByRole<HTMLButtonElement>("button", { name: "Next page" });
  expect([next.getAttribute("aria-disabled"), next.disabled]).toEqual(["true", false]);
  fireEvent.click(next);
  expect(screen.getByText("Page 3 of 3. The marked place is on page 2.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open page 3" }).getAttribute("href")).toBe("/api/projects/p/files/f#page=3");
});

it("never draws more pixels than a phone can hold", async () => {
  vi.stubGlobal("devicePixelRatio", 4);
  for (const size of [{ width: 595, height: 842 }, { width: 20000, height: 90 }]) {
    const { container } = show(Promise.resolve(pdf(1, undefined, size)));
    fireEvent.click(await screen.findByRole("button", { name: "Enlarge" }));
    await screen.findByText(/^Page 1 of 1/);
    const canvas = container.querySelector("canvas")!;
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(MAX_PIXELS);
    expect(Math.max(canvas.width, canvas.height)).toBeLessThanOrEqual(8192);
    cleanup();
  }
  vi.unstubAllGlobals();
});

it("says why nothing is shown, and still offers the file", async () => {
  for (const [opened, words] of [
    [named("PasswordException"), "This PDF is locked with a password, so its pages cannot be shown here."],
    [named("InvalidPDFException"), "This PDF is damaged, so its pages cannot be shown here."],
    [named("ResponseException"), "The PDF could not be opened."],
    [async () => pdf(1), "This PDF has 1 page, so page 4 is not in it."],
  ] as const) {
    show(opened(), 4);
    expect((await screen.findByRole("alert")).textContent).toBe(words);
    expect(screen.getByRole("link", { name: "Open page 4" })).toBeTruthy();
    expect(screen.queryByTestId("source-mark")).toBeNull();
    cleanup();
  }
});

it("refuses a page that cannot be drawn whole, and the others still open", async () => {
  show(Promise.resolve(pdf(2, async page => { if (page === 1) throw new Error("broken"); })));
  expect((await screen.findByRole("alert")).textContent).toBe("Page 1 could not be drawn whole, so it is not shown.");
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByText("Page 2 of 2. The marked place is on page 1.");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("does not call a page shown, or mark it, while it is being drawn again", async () => {
  let held = false;
  const waiting = () => {
    expect(screen.getByRole("status").textContent).toBe("Drawing page 1 of 2…");
    expect(screen.queryByTestId("source-mark")).toBeNull();
  };
  const open = async () => {
    held = false;
    show(Promise.resolve(pdf(2, async page => { if (page === 2) throw new Error("broken"); if (held) await new Promise(() => {}); })));
    await screen.findByText("Page 1 of 2.");
    held = true;
  };
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Enlarge" }));
  waiting();
  cleanup();
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
  waiting();
});

it("does not pass off a page with an unreadable scan as an empty one", async () => {
  show(Promise.resolve(pdf(1, undefined, undefined, [{}, null])));
  expect((await screen.findByRole("alert")).textContent).toBe("Page 1 could not be drawn whole, so it is not shown.");
});

it("refuses every page that shares an unreadable picture, and only those", async () => {
  show(Promise.resolve(pdf(3, undefined, undefined, undefined, [["g_bad", null], ["g_good", {}]], page => page === 2 ? ["g_good"] : ["g_good", "g_bad"])));
  expect((await screen.findByRole("alert")).textContent).toBe("Page 1 could not be drawn whole, so it is not shown.");
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByText("Page 2 of 3. The marked place is on page 1.");
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Page 3 could not be drawn whole, so it is not shown.");
});

it("stops reading and drawing when it closes", async () => {
  const view = show(Promise.resolve(pdf(1, () => new Promise(() => {}))));
  await screen.findByText("Drawing page 1 of 1…");
  await new Promise(resolve => setTimeout(resolve));
  view.unmount();
  expect(cancel).toHaveBeenCalled();
  expect(release).toHaveBeenCalled();
  expect(destroy).toHaveBeenCalled();
});
