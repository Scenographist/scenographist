import { beforeEach, expect, it } from "vitest";
import { json, registerUser, requestAs, resetDatabase } from "./helpers";
beforeEach(resetDatabase);
it("passes a scene Durable Object upgrade through secureHeaders, auth and rateLimit", async () => {
  const user = await registerUser("spike@example.test");
  const p = await requestAs(
    user,
    "/api/projects",
    json("POST", {
      title: "Spike",
      category: "stage-design",
      chatType: "concept",
    }),
  );
  const project = (await p.json()) as { id: string };
  const created = await requestAs(
    user,
    `/api/projects/${project.id}/scenes`,
    json("POST", {}),
  );
  const { id } = (await created.json()) as { id: string };
  const res = await requestAs(user, `/api/scenes/${id}/live`, {
    headers: { Upgrade: "websocket" },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  ws.close(1000);
});
