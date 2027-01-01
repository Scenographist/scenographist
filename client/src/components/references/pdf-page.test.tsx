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

it("turns to another place in the same file without reading the file again, and marks the page that is shown", async () => {
  const onPage = vi.fn(), onPages = vi.fn(), onMark = vi.fn();
  library.getDocument.mockReturnValue({ promise: Promise.resolve(pdf(3)), destroy });
  const at = (page: number, place?: typeof region) => <PdfPage url="/f" page={page} region={place} onPage={onPage} onPages={onPages} onMark={onMark} />;
  const view = render(at(1));
  await screen.findByText("Page 1 of 3.");
  expect(onPages).toHaveBeenCalledWith(3);
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  // No mark yet, so there is no marked page to name.
  await screen.findByText("Page 2 of 3.");
  expect(onPage).toHaveBeenCalledWith(2);
  view.rerender(at(3, { ...region }));
  await screen.findByText("Page 3 of 3.");
  // Looked away, then the same place chosen again.
  fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
  await screen.findByText("Page 2 of 3. The marked place is on page 3.");
  view.rerender(at(3, { ...region }));
  await screen.findByText("Page 3 of 3.");
  expect(screen.getByTestId("mark-layer")).toBeTruthy();
  // A page the file does not have leaves a way back.
  view.rerender(at(9));
  expect((await screen.findByRole("alert")).textContent).toBe("This PDF has 3 pages, so page 9 is not in it.");
  fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
  await screen.findByText("Page 3 of 3.");
  expect(library.getDocument).toHaveBeenCalledTimes(1);
});

it("asks to look again only when reading failed for a reason that may pass", async () => {
  const onFail = vi.fn();
  for (const name of ["InvalidPDFException", "ResponseException"]) {
    library.getDocument.mockReturnValue({ promise: named(name)(), destroy });
    render(<PdfPage url="/f" page={1} onFail={onFail} />);
    await screen.findByRole("alert");
    expect(onFail).toHaveBeenCalledTimes(name === "ResponseException" ? 1 : 0);
    cleanup();
  }
});

/** A page of A4 whose text the test gives, as the library hands it over. */
const withText = (numPages: number, text: (page: number) => Promise<string[]>) => {
  const file = pdf(numPages);
  return { ...file, getPage: async (page: number) => ({
    ...await file.getPage(page),
    getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale, convertToViewportPoint: (x: number, y: number) => [x * scale, (842 - y) * scale] }),
    getTextContent: async () => ({ items: (await text(page)).map((str, n) => ({ str, transform: [10, 0, 0, 10, 50, 800 - n * 12], width: 60, height: 10 })) }),
  }) };
};
const offer = (numPages: number, text: (page: number) => Promise<string[]>, onTake = vi.fn()) => {
  library.getDocument.mockReturnValue({ promise: Promise.resolve(withText(numPages, text)), destroy });
  render(<PdfPage url="/f" page={1} onTake={onTake} />);
  return onTake;
};
const sizes = () => screen.findByRole("button", { name: "Sizes in the text" });

it("lists the lines with sizes only when asked, and hands over the one picked", async () => {
  const onTake = offer(1, async () => ["Scale 1:50", "Opening 2,00 m x 2,10 m", "2000"]);
  fireEvent.click(await sizes());
  await screen.findByText("2 lines on page 1 may hold a size. Pick one to start a statement from it. Picking saves nothing.");
  expect(onTake).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Use 2000" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use 2,10 m from “Opening 2,00 m x 2,10 m”" }));
  expect(onTake).toHaveBeenCalledExactlyOnceWith({ page: 1, text: "Opening 2,00 m x 2,10 m", written: "2,10 m", size: "2.10", unit: "m", region: { left: 0.084, top: 0.052, right: 0.185, bottom: 0.068 } });
  fireEvent.click(await sizes());
  expect(screen.queryByRole("list")).toBeNull();
});

it("says so when a page has no text, no size, or cannot be read", async () => {
  for (const [text, words] of [[async () => [], "No text on this page. Mark it by hand."], [async () => ["Section A"], "No size was found in the text of page 1. Mark it by hand."]] as const) {
    offer(1, text as never);
    fireEvent.click(await sizes());
    await screen.findByText(words);
    cleanup();
  }
  let calls = 0;
  offer(1, async () => { if (calls++) throw new Error("broken"); return ["2.00"]; });
  fireEvent.click(await sizes());
  await screen.findByText("The text of page 1 could not be read. Mark it by hand.");
});

it("cuts a long list and says so", async () => {
  offer(1, async () => Array.from({ length: 60 }, (_, n) => `Beam ${n} 2.00 m`));
  fireEvent.click(await sizes());
  await screen.findByText(/^60 lines on page 1 may hold a size\. Only the first 50 are listed: mark the others by hand\./);
  expect(screen.getAllByRole("listitem")).toHaveLength(50);
});

it("never shows one page's sizes on another", async () => {
  let answer = (_: string[]) => {}, calls = 0;
  offer(2, page => page === 1 && calls++ ? new Promise(give => { answer = give; }) : Promise.resolve([`${page}.00 m`]));
  fireEvent.click(await sizes());
  await screen.findByText("Reading the text of page 1…");
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  answer(["1.00 m"]);
  await screen.findByText("Page 2 of 2.");
  expect(screen.queryByRole("list")).toBeNull();
  fireEvent.click(await sizes());
  await screen.findByRole("button", { name: "Use 2.00 m" });
  expect(screen.queryByRole("button", { name: "Use 1.00 m" })).toBeNull();
});

it("offers no sizes where nothing can take them, or while no page is shown", async () => {
  show(Promise.resolve(pdf(1)));
  await screen.findByText("Page 1 of 1.");
  expect(screen.queryByRole("button", { name: "Sizes in the text" })).toBeNull();
  cleanup();
  library.getDocument.mockReturnValue({ promise: named("PasswordException")(), destroy });
  render(<PdfPage url="/f" page={1} onTake={vi.fn()} />);
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "Sizes in the text" })).toBeNull();
});
