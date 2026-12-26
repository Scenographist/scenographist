import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { publicationManifestSchema, sealPublication } from "@shared/export/take-publication";
import { applyOps, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import type { Take } from "@shared/takes";
import saved from "../../../../tests/fixtures/publication/external-return-case.json";
import "@shared/registrations";
import { sceneOutboxes } from "@/lib/scene-outbox";
import { ReviewReturn } from "./review-return";

const take = { id: "t1", number: 1, name: "Sent" } as Take;
const plain = { ...saved, current: saved.current as unknown as Scene };
let fx = plain;
let server: Scene, client: QueryClient;
let batches: { baseRevision: number; ops: SceneOp[] }[], published: boolean, refuse: string | null, lose: boolean;

beforeEach(() => {
  fx = plain;
  server = structuredClone(fx.current);
  batches = [];
  published = true;
  refuse = null;
  lose = false;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/takes/t1/publication")
      return published ? reply({ digest: fx.publication.digest, manifest: fx.publication.manifest }) : reply({ error: "Not found" }, 404);
    if (url === "/api/auth/user") return reply({ id: "me" });
    if (url === `/api/scenes/${server.id}/ops`) {
      const batch = JSON.parse(String(init!.body));
      batches.push(batch);
      if (lose) throw new TypeError("Failed to fetch");
      if (refuse) return reply({ error: refuse }, 422);
      if (batch.baseRevision !== server.revision) return reply({ error: "The scene has moved on" }, 409);
      server = { ...applyOps(server, batch.ops), revision: server.revision + 1 };
      return reply(server);
    }
    if (url.startsWith(`/api/scenes/${server.id}/ops?`)) return reply([]);
    if (url === `/api/scenes/${server.id}`) return lose ? Promise.reject(new TypeError("Failed to fetch")) : reply(server);
    throw new Error(`Unexpected ${url}`);
  }));
});
afterEach(() => { cleanup(); client.clear(); vi.unstubAllGlobals(); });

function Host() {
  const scene = useQuery<Scene>({ queryKey: ["/api/scenes", server.id], queryFn: async () => server, staleTime: Infinity });
  return scene.data ? <ReviewReturn take={take} scene={scene.data} onClose={() => {}} /> : null;
}
async function setup(body: unknown = fx.returned, name = "return.json") {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["/api/scenes", server.id], server);
  client.setQueryData(["/api/auth/user"], { id: "me" });
  render(<QueryClientProvider client={client}><Host /></QueryClientProvider>);
  await choose(body, name);
}
async function choose(body: unknown, name = "return.json") {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const file = new File([text], name, { type: "application/json" });
  Object.defineProperty(file, "text", { value: async () => text });
  fireEvent.change(await screen.findByLabelText("Return file"), { target: { files: [file] } });
}
const row = (id: string | null, properties = {}) => ({ action: "observe", sourceId: id, occurrenceId: id, properties });
const property = async (object: RegExp, field: string) => within(await screen.findByRole("article", { name: object })).getByRole("group", { name: field });
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

it("shows Sent, Current and Returned, applies only what was accepted, and one undo puts it back", async () => {
  const before = structuredClone(server);
  await setup();
  const name = await property(/obj_plinth/, "Name");
  expect(within(name).getAllByRole("definition").map((d) => d.textContent)).toEqual(["Bench", "Bench", "Bench returned"]);
  expect(button("Apply 0 to the scene").disabled).toBe(true);
  expect(batches).toEqual([]);
  fireEvent.click(within(name).getByRole("button", { name: "Accept returned" }));
  fireEvent.click(button("Apply 1 to the scene"));
  await screen.findByText(/^Applied 1 change as scene revision/);
  expect(batches).toHaveLength(1);
  expect(batches[0].baseRevision).toBe(before.revision);
  expect(server.objects[1]).toEqual({ ...before.objects[1], name: "Bench returned" });
  // The sibling keeps its own local position, material and name.
  expect(server.objects[0]).toEqual(before.objects[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Undo these changes" }));
  await screen.findByText(/^Undone/);
  expect(server.objects).toEqual(before.objects);
});

it("offers nothing to apply when the same return is brought in again", async () => {
  await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Accept all 3" }));
  fireEvent.click(button("Apply 3 to the scene"));
  await screen.findByText(/^Applied 3 changes/);
  await choose(fx.returned);
  await screen.findByText(/^0 can be accepted/);
  expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
  expect(batches).toHaveLength(1);
});

it("keeps the current value where both sides changed, and says so in words", async () => {
  await setup({ ...fx.returned, objects: [row("obj_chair", { position_m: { x: 5, y: 0.45, z: -2 } })] });
  const position = await property(/obj_chair/, "Position");
  expect(position.textContent).toContain("Changed in both · current kept");
  expect(position.textContent).toContain("x 2.5 m");
  expect(within(position).queryByRole("button")).toBeNull();
});

it("holds a lost ID until a person matches it, and can take the match back", async () => {
  await setup({ ...fx.returned, objects: [row(null, { name: "Found again" })] });
  await screen.findByText(/Its ID was lost/);
  expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
  fireEvent.change(screen.getByLabelText(/^Match to/), { target: { value: "obj_plinth" } });
  fireEvent.click(within(await property(/obj_plinth/, "Name")).getByRole("button", { name: "Accept returned" }));
  fireEvent.click(button("Remove match"));
  await screen.findByText(/Its ID was lost/);
  fireEvent.change(screen.getByLabelText(/^Match to/), { target: { value: "obj_plinth" } });
  fireEvent.click(within(await property(/obj_plinth/, "Name")).getByRole("button", { name: "Accept returned" }));
  fireEvent.click(button("Apply 1 to the scene"));
  await screen.findByText(/^Applied 1 change/);
  expect(server.objects[1].name).toBe("Found again");
});

it("never deletes: explicit deletions are held and left-out objects are kept", async () => {
  await setup({ ...fx.returned, objects: [{ ...row("obj_plinth"), action: "delete" }] });
  await screen.findByText(/The other editor deleted it\. It is kept here/);
  expect(screen.getByText(/leaving an object out is not a deletion/).textContent).toContain("obj_chair");
  expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
});

it("shows a visual-only return without anything to accept", async () => {
  await setup({ ...fx.returned, mode: "visual_reference" });
  expect((await screen.findAllByText(/For reference only/)).length).toBe(2);
  expect(screen.queryByRole("button", { name: /^Accept/ })).toBeNull();
});

it.each([
  ["not json", /This file is not JSON/],
  [{ format: "other" }, /not a return Scenographist can read/],
])("explains a file it cannot read", async (body, message) => {
  await setup(body);
  expect((await screen.findByRole("alert")).textContent).toMatch(message);
});

it("explains a return made from another publication, and an unpublished take", async () => {
  await setup({ ...fx.returned, sentDigest: "a".repeat(64) });
  expect((await screen.findByRole("alert")).textContent).toContain("different publication");
  cleanup();
  published = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Host /></QueryClientProvider>);
  expect((await screen.findByRole("alert")).textContent).toContain("has not been published");
});

it("compares again when the scene moves on, dropping an acceptance that has become a conflict", async () => {
  await setup();
  fireEvent.click(within(await property(/obj_plinth/, "Name")).getByRole("button", { name: "Accept returned" }));
  expect(button("Apply 1 to the scene").disabled).toBe(false);
  server = { ...applyOps(server, [{ type: "rename", id: "obj_plinth", name: "Someone else's name" } as SceneOp]), revision: server.revision + 1 };
  client.setQueryData(["/api/scenes", server.id], server);
  await waitFor(async () => expect((await property(/obj_plinth/, "Name")).textContent).toContain("Changed in both"));
  expect(button("Apply 0 to the scene").disabled).toBe(true);
});

it("keeps the choices and names the reason when the server refuses", async () => {
  refuse = "The object is locked";
  const before = structuredClone(server);
  await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Accept all 3" }));
  fireEvent.click(button("Apply 3 to the scene"));
  expect((await screen.findByRole("alert")).textContent).toContain("The object is locked");
  expect(server).toEqual(before);
  expect(button("Apply 3 to the scene").disabled).toBe(false);
});

it("does not call an unanswered save applied, and does not send it twice", async () => {
  lose = true;
  await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Accept all 3" }));
  fireEvent.click(button("Apply 3 to the scene"));
  expect((await screen.findByRole("alert")).textContent).toContain("Not saved yet");
  expect(screen.queryByText(/^Applied/)).toBeNull();
  expect(batches).toHaveLength(1);
  for (const b of screen.queryAllByRole("button", { name: /^Apply/ })) expect((b as HTMLButtonElement).disabled).toBe(true);
});

it("sends nothing when the scene moved on, or another edit is waiting, after the comparison", async () => {
  await setup();
  const box = sceneOutboxes(client).for(server.id), ops = [{ type: "rename", id: "obj_plinth", name: "Late" } as SceneOp];
  await box.editAt(server.revision - 1, ops);
  expect(batches).toEqual([]);
  expect(box.snapshot().refused?.message).toContain("Nothing was applied");
  box.dismissRefused();
  lose = true;
  await box.edit([{ type: "rename", id: "obj_chair", name: "Waiting" } as SceneOp]);
  await box.editAt(server.revision, ops);
  expect(batches).toHaveLength(1);
  expect(box.snapshot()).toMatchObject({ count: 1, refused: { message: expect.stringContaining("Nothing was applied") } });
});

/** The saved case with a lighting bar and one fixture hung on it. */
async function withBar(over: Partial<SceneObject> = {}) {
  const like = plain.current.objects[0], entry = saved.publication.manifest.objects[0];
  const bar = { ...like, id: "lx1", name: "LX 1", kind: "lighting_position", group: "lights", material: null, params: { type: "bar", label: "LX1", length: 12, height: 6 },
    position: { x: 0, y: 6, z: -2.5 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 12, depth: 0.1, height: 0.1 } } as unknown as SceneObject;
  const spot = { ...bar, id: "spot", name: "Front spot", kind: "fixture", position: { x: -5, y: 5.75, z: -2.5 }, size: { width: 0.3, depth: 0.3, height: 0.4 },
    params: { type: "profile", mode: "1ch", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "Front", positionId: "lx1", offset: 1, focus: { x: 1, y: 0, z: 2 }, beamAngle: 26 }, ...over } as unknown as SceneObject;
  const objects = [...saved.publication.manifest.objects, ...[bar, spot].map((o, i) => ({ ...entry, id: o.id, name: o.name, kind: o.kind,
    position_m: o.position, rotation_deg: o.rotation, size_m: o.size, materialId: null, layoutNode: saved.publication.manifest.objects.length + i }))];
  const publication = await sealPublication(publicationManifestSchema.parse({ ...saved.publication.manifest, objects }));
  const current = { ...plain.current, objects: [...plain.current.objects, bar, spot] };
  fx = { ...plain, publication, current, returned: { ...plain.returned, sentDigest: publication.digest, objects: [row("lx1", { position_m: { x: 0, y: 4, z: -2.5 } })] } } as unknown as typeof plain;
  server = structuredClone(current);
  await setup();
  fireEvent.click(await screen.findByRole("button", { name: "Accept all 1" }));
}

it("names what a returned lighting bar takes along, saves it as one edit and undoes it whole", async () => {
  await withBar();
  const before = structuredClone(server);
  expect(screen.getByText(/^Moves with its lighting bar/).textContent).toContain("Front spot.");
  fireEvent.click(button("Apply 1 to the scene"));
  await screen.findByText(/^Applied 1 change as scene revision/);
  expect(batches).toHaveLength(1);
  const at = (id: string) => server.objects.find((o) => o.id === id)!;
  expect(at("lx1")).toMatchObject({ position: { y: 4 }, params: { height: 4 } });
  expect(at("spot").position).toEqual({ x: -5, y: 3.75, z: -2.5 });
  fireEvent.click(await screen.findByRole("button", { name: "Undo these changes" }));
  await screen.findByText(/^Undone/);
  expect(server.objects).toEqual(before.objects);
});

it("says why a returned lighting bar cannot move when a fixture on it is locked", async () => {
  await withBar({ locked: true });
  expect(button("Apply 1 to the scene").disabled).toBe(true);
  expect(screen.getByText(/Front spot hangs on it and is locked/)).toBeTruthy();
  expect(batches).toEqual([]);
});
