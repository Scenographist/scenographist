// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ChatMessage } from "./chat-message";

it("names the files a saved message was sent with (#1083)", () => {
  const url = `/api/projects/p1/files/${"a".repeat(64)}`;
  render(<ChatMessage message={{ id: "m1", chatId: "c1", projectId: "p1", role: "user", content: "Like this hall", createdAt: "2027-01-02T10:00:00.000Z",
    attachments: [{ id: "f1", name: "hall-plan.png", type: "image", size: 9, url }] }} />);
  expect(screen.getByTestId("attachment-f1").textContent).toBe("hall-plan.png");
});
