import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { degrees, PDFDocument, PDFHexString, PDFName, PDFString, rgb, StandardFonts, type PDFPage } from "pdf-lib";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fixtureOwner } from "./fixture-auth";
import { briefDestinationKnown } from "./brief-destination";

// Page 3 is stored on its side and turned upright by its own Rotate entry, as many plotted drawings are.
const region = { left: .25, top: .3, right: .5, bottom: .55 };

const save = async (pdf: PDFDocument) => Buffer.from(await pdf.save({ useObjectStreams: false }));
const draw = (pdf: PDFDocument, page: PDFPage, operators: string) =>
  page.node.addContentStream(pdf.context.register(pdf.context.stream(operators)));

/** 1 portrait, 2 landscape with the fonts, map and colours the app must supply itself, 3 turned, 4 a scan, 5 and 6 the same scan that cannot be read, 7 a broken page. */
async function plan() {
  const pdf = await PDFDocument.create(), sans = await pdf.embedFont(StandardFonts.Helvetica);
  const [cover, sheet, turned, scan, unread, again, broken] = [[595, 842], [842, 595], [842, 595], [595, 842], [595, 842], [595, 842], [595, 842]].map(size => pdf.addPage(size as [number, number]));
  cover.drawText("A-101 Gallery A", { x: 60, y: 760, size: 24, font: sans });
  // A link, a field with a script and a script on opening: none may act.
  const act = pdf.context.obj({ S: "JavaScript", JS: PDFString.of("app.launchURL('https://outside.example.test/script')") });
  pdf.catalog.set(PDFName.of("OpenAction"), act);
  cover.node.set(PDFName.of("Annots"), pdf.context.obj([
    pdf.context.obj({ Type: "Annot", Subtype: "Link", Rect: [60, 750, 260, 790], A: { S: "URI", URI: PDFString.of("https://outside.example.test/link") } }),
    pdf.context.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", T: PDFString.of("note"), Rect: [60, 600, 260, 640], AA: { Fo: act } }),
  ]));

  // Neither font is in the file: the symbols and the Japanese character map come from the app.
  sheet.node.set(PDFName.of("Resources"), pdf.context.obj({ Font: {
    S: { Type: "Font", Subtype: "Type1", BaseFont: "Symbol" },
    J: { Type: "Font", Subtype: "Type0", BaseFont: "HeiseiMin-W3", Encoding: "90ms-RKSJ-H", DescendantFonts: [pdf.context.obj({
      Type: "Font", Subtype: "CIDFontType0", BaseFont: "HeiseiMin-W3", CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Japan1"), Supplement: 2 }, DW: 1000,
      FontDescriptor: { Type: "FontDescriptor", FontName: "HeiseiMin-W3", Flags: 4, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80 } })] },
  } }));
  draw(pdf, sheet, "0 1 1 0 k 400 100 200 100 re f 0 g BT /S 40 Tf 60 400 Td (abc) Tj ET BT /J 40 Tf 60 300 Td <8f4291e4> Tj ET");

  // Written as it is seen: 595 wide, 842 high, from the bottom left. The tinted box is exactly the marked area.
  turned.setRotation(degrees(90));
  const words = turned.node.newFontDictionary("H", sans.ref);
  const text = (x: number, y: number, size: number, value: string) => `BT /${words.asString().slice(1)} ${size} Tf ${x} ${y} Td (${value}) Tj ET`;
  draw(pdf, turned, `0 1 -1 0 842 0 cm
    .8 .93 .9 rg ${595 * region.left} ${842 * (1 - region.bottom)} ${595 * (region.right - region.left)} ${842 * (region.bottom - region.top)} re f
    0 g 0 G 6 w 90 200 415 500 re S 90 480 m 180 480 l 265 480 m 505 480 l S
    1 w 180 520 m 265 520 l 180 512 m 180 528 l 265 512 m 265 528 l 90 730 m 505 730 l 90 722 m 90 738 l 505 722 m 505 738 l S
    340 300 80 60 re S 340 580 80 60 re S
    ${text(207, 530, 16, "2.00")} ${text(280, 740, 16, "12.00")} ${text(350, 370, 12, "bench 1")} ${text(350, 650, 12, "plinth")} ${text(320, 495, 12, "display wall")}
    ${text(90, 120, 13, "A-101 - Gallery A - rev 3 - metres")}`);

  scan.drawImage(await pdf.embedPng(readFileSync("client/public/favicon.png")), { x: 40, y: 200, width: 500, height: 500 });
  const picture = pdf.context.register(pdf.context.stream(new Uint8Array(400).fill(7),
    { Type: "XObject", Subtype: "Image", Width: 100, Height: 100, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "DCTDecode" }));
  for (const page of [unread, again]) {
    page.node.set(PDFName.of("Resources"), pdf.context.obj({ XObject: { P: picture } }));
    draw(pdf, page, "400 0 0 400 100 200 cm /P Do");
  }
  draw(pdf, broken, "10 10 100 100 re f /Missing Do");
  // As heavy as a real drawing set, so the file is read in parts.
  pdf.context.register(pdf.context.stream(randomBytes(3_000_000)));
  return save(pdf);
}

async function locked() {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  // The keys match no password, so the reader must ask for one.
  const key = PDFHexString.of("5a".repeat(32));
  pdf.context.trailerInfo.Encrypt = pdf.context.register(pdf.context.obj({ Filter: "Standard", V: 1, R: 2, P: -4, O: key, U: key }));
  pdf.context.trailerInfo.ID = pdf.context.obj([PDFHexString.of("00".repeat(16)), PDFHexString.of("00".repeat(16))]);
  return save(pdf);
}

async function sources(context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  const { id } = await (await context.request.post("/api/projects", { data: { title: "Gallery study", category: "stage-design", chatType: "concept" } })).json() as { id: string };
  const upload = async (data: Buffer) => {
    const file = await context.request.post(`/api/projects/${id}/files`, { headers: { "content-type": "application/pdf", "x-filename": "plan.pdf" }, data });
    expect(file.status(), await file.text()).toBe(201);
    return (await file.json() as { id: string }).id;
  };
  const drawing = await upload(await plan());
  const places = [[drawing, 3], [await upload(await locked()), 1], [await upload(Buffer.from("%PDF-1.7\nnothing that can be read")), 1], [drawing, 9]] as const;
  expect((await context.request.put(`/api/projects/${id}/brief-draft`, { data: { baseVersion: 0, mutationId: crypto.randomUUID(), brief: "Gallery with one opening.", discipline: null, references: [], fields: {} } })).status()).toBe(201);
  for (const [i, [fileId, page]] of places.entries()) {
    const bound = await context.request.post(`/api/projects/${id}/brief-draft/assertions`, { data: { baseVersion: i + 1, mutationId: crypto.randomUUID(),
      change: { kind: "bind", decision: { id: `source-${i}`, locator: { kind: "pdf", fileId, page, region }, intent: { role: "context", description: `Place ${i + 1}` }, confidence: "unverified", outputIds: ["opening"] } } } });
    expect(bound.status(), await bound.text()).toBe(200);
  }
}

async function evidence(page: Page) {
  await page.goto("/dashboard");
  await briefDestinationKnown(page);
  await page.getByText("Saved draft and experience details", { exact: true }).press("Enter");
  const form = page.getByRole("region", { name: "Brief", exact: true });
  await form.getByRole("button", { name: "Resume saved draft" }).press("Enter");
  return form.getByRole("region", { name: "Saved reference evidence" });
}

/** The colour on the canvas at a fraction of its size. */
const colourAt = (page: Page, x: number, y: number) => page.getByRole("dialog").locator("canvas").evaluate((el: HTMLCanvasElement, [x, y]) =>
  Array.from(el.getContext("2d")!.getImageData(Math.floor(el.width * x), Math.floor(el.height * y), 1, 1).data.slice(0, 3)), [x, y]);

for (const [width, height, deviceScaleFactor] of [[1440, 900, 1], [390, 844, 3]] as const) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height }, deviceScaleFactor });

    test("a reference PDF opens at its page, with the marked place over what was read", async ({ page, context }) => {
      await sources(context, `reference-pdf-${width}`);
      const outside: string[] = [], files: { name: string; type: string }[] = [], refused: string[] = [];
      const origin = new URL(test.info().project.use.baseURL!).origin;
      page.on("request", request => { if (!request.url().startsWith(origin) && !/^(data|blob):/.test(request.url())) outside.push(request.url()); });
      page.on("response", response => { if (/pdf/.test(response.url()) && /\/assets\//.test(response.url())) files.push({ name: response.url().split("/").at(-1)!, type: response.headers()["content-type"] ?? "" }); });
      page.on("console", message => { if (/Content Security Policy|fake worker/i.test(message.text())) refused.push(message.text()); });

      const list = await evidence(page);
      await list.getByRole("button", { name: "Show source 1," }).press("Enter");
      await expect(list.getByRole("link", { name: "Open page 3" })).toHaveAttribute("href", /#page=3$/);
      // Nothing of the reader is downloaded until a PDF opens.
      expect(files).toEqual([]);

      const open = list.getByRole("button", { name: "View page 3 here" });
      await open.press("Enter");
      const dialog = page.getByRole("dialog", { name: "The original PDF" }), status = dialog.getByRole("status");
      await expect(status).toHaveText("Page 3 of 7, turned 90° as the file asks.");
      const sheet = dialog.getByRole("img", { name: "Page 3 of the reference PDF" });
      const covers = async () => {
        const [box, mark] = [(await sheet.boundingBox())!, (await dialog.getByTestId("source-mark").boundingBox())!];
        expect(box.height / box.width).toBeCloseTo(842 / 595, 1);
        expect(Math.abs(mark.x - (box.x + box.width * region.left))).toBeLessThan(2);
        expect(Math.abs(mark.y - (box.y + box.height * region.top))).toBeLessThan(2);
        expect(Math.abs(mark.width - box.width * (region.right - region.left))).toBeLessThan(2);
      };
      await covers();
      // The drawing's tinted box fills the marked place and stops at its edges.
      for (const [x, y, colour] of [[.27, .32, [204, 237, 230]], [.48, .53, [204, 237, 230]], [.23, .4, [255, 255, 255]], [.52, .4, [255, 255, 255]], [.4, .28, [255, 255, 255]], [.4, .57, [255, 255, 255]]] as const)
        expect(await colourAt(page, x, y), `${x}, ${y}`).toEqual(colour);
      expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations.map(v => v.id)).toEqual([]);
      await page.screenshot({ path: test.info().outputPath(`pdf-${width}.png`), animations: "disabled" });

      await dialog.getByRole("button", { name: "Enlarge" }).press("Enter");
      await expect(dialog.getByRole("button", { name: "Fit the page" })).toBeVisible();
      // The outline comes back, and the view moves to it, only once the larger page is drawn.
      await expect(status).toHaveText("Page 3 of 7, turned 90° as the file asks.");
      await covers();
      const frame = (await dialog.getByRole("region", { name: "The page" }).boundingBox())!, near = (await dialog.getByTestId("source-mark").boundingBox())!;
      const [x, y] = [near.x + near.width / 2, near.y + near.height / 2];
      expect(x > frame.x && x < frame.x + frame.width && y > frame.y && y < frame.y + frame.height).toBe(true);
      await expect.poll(() => dialog.locator("canvas").evaluate((el: HTMLCanvasElement) => el.width)).toBeGreaterThan(1100);
      expect(await dialog.locator("canvas").evaluate((el: HTMLCanvasElement) => el.width * el.height)).toBeLessThanOrEqual(5_000_000);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await dialog.getByRole("button", { name: "Fit the page" }).press("Enter");

      // A scan, a page that cannot be drawn whole, and back through a landscape page to the first.
      const next = dialog.getByRole("button", { name: "Next page" }), previous = dialog.getByRole("button", { name: "Previous page" });
      await next.press("Enter");
      await expect(status).toHaveText("Page 4 of 7. It holds no text that can be read, so it may be a scan. The marked place is on page 3.");
      await expect(dialog.getByTestId("source-mark")).toHaveCount(0);
      for (const broken of [5, 6, 7]) {
        await next.press("Enter");
        await expect(dialog.getByRole("alert")).toHaveText(`Page ${broken} could not be drawn whole, so it is not shown.`);
        await expect(dialog.locator("canvas")).toHaveCount(0);
        await expect(dialog.getByRole("link", { name: `Open page ${broken}` })).toHaveAttribute("href", new RegExp(`#page=${broken}$`));
      }
      await expect(next).toBeDisabled();
      await expect(next).toBeFocused();
      for (let i = 0; i < 5; i++) await previous.press("Enter");
      await expect(status).toHaveText("Page 2 of 7, landscape. The marked place is on page 3.");
      const landscape = (await dialog.getByRole("img", { name: "Page 2 of the reference PDF" }).boundingBox())!;
      expect(landscape.width).toBeGreaterThan(landscape.height);
      await previous.press("Enter");
      await expect(status).toHaveText("Page 1 of 7. The marked place is on page 3.");
      await expect(previous).toBeDisabled();
      await expect(previous).toBeFocused();
      // The file's link, field and script stay inert.
      await expect(dialog.getByRole("link")).toHaveCount(1);
      await expect(dialog.locator("input, textarea, iframe, object, embed")).toHaveCount(0);

      await page.keyboard.press("Escape");
      await expect(open).toBeFocused();
      expect(outside).toEqual([]);
      expect(refused).toEqual([]);
      // Fonts, character map, colour decoder and profile are the app's own files, not the page shell.
      expect(files.map(file => file.name)).toEqual(expect.arrayContaining(["FoxitSymbol.pfb", "90ms-RKSJ-H.bcmap", "qcms_bg.wasm", "CGATS001Compat-v2-micro.icc"]));
      expect(files.filter(file => /html/.test(file.type))).toEqual([]);
    });
  });
}

test("a locked or damaged PDF, or a page it does not have, says so and keeps the way out", async ({ page, context }) => {
  await sources(context, "reference-pdf-refused");
  const list = await evidence(page);
  for (const [source, marked, words] of [
    [2, 1, "This PDF is locked with a password, so its pages cannot be shown here."],
    [3, 1, "This PDF is damaged, so its pages cannot be shown here."],
    [4, 9, "This PDF has 7 pages, so page 9 is not in it."],
  ] as const) {
    await list.getByRole("button", { name: `Show source ${source},` }).press("Enter");
    await list.getByRole("button", { name: `View page ${marked} here` }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "The original PDF" });
    await expect(dialog.getByRole("alert")).toHaveText(words);
    await expect(dialog.getByRole("status")).toHaveText("");
    await expect(dialog.getByRole("link", { name: `Open page ${marked}` })).toBeVisible();
    await expect(dialog.locator("canvas")).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
});
