import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it } from "vitest";
import { refreshEdits } from "./edit-lists";

let client: QueryClient, sent: { key: string; answer: (edits: number[]) => void }[], stop: (() => void)[];
beforeEach(() => { client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }); sent = []; stop = []; });
afterEach(() => { stop.forEach((end) => end()); client.clear(); });
const settle = () => new Promise((done) => setTimeout(done, 0));
const open = (key: string) => {
  const list = new QueryObserver<number[]>(client, { queryKey: [key], queryFn: () => new Promise((answer) => { sent.push({ key, answer }); }) });
  stop.push(list.subscribe(() => {}));
  return () => list.getCurrentResult().data;
};

it("has an edit that was saved while the list was read for the first time", async () => {
  const list = open("/api/scenes/a/ops?since=3");
  expect(sent).toHaveLength(1);
  // Revision 5 arrives while the answer that ends at 4 is still on its way.
  const done = refreshEdits(client, "a");
  await settle();
  expect(sent).toHaveLength(2);
  sent[0].answer([4]);
  sent[1].answer([4, 5]);
  await done;
  expect(list()).toEqual([4, 5]);
});

it("keeps showing a list while it is read again, and leaves other scenes and requests alone", async () => {
  const list = open("/api/scenes/a/ops?since=3"), other = open("/api/scenes/ab/ops?since=3"), jobs = open("/api/scenes/a/jobs");
  sent.forEach(({ answer }) => answer([4]));
  await settle();
  const done = refreshEdits(client, "a");
  await settle();
  expect(list()).toEqual([4]);
  expect(sent.slice(3).map(({ key }) => key)).toEqual(["/api/scenes/a/ops?since=3"]);
  sent[3].answer([4, 5]);
  await done;
  expect([list(), other(), jobs()]).toEqual([[4, 5], [4], [4]]);
});
