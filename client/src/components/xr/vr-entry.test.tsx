import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { xrWorldFromSnapshot } from "@shared/xr/navigation";
import { VrEntry } from "./vr-entry";
import { landmarkScene, landmarkViewpoints } from "../../../../tests/fixtures/xr/landmarks";
import { MockSession, MockXr } from "../../../../tests/fixtures/xr/mock-xr";

afterEach(cleanup);
const world = () => xrWorldFromSnapshot("take-a", landmarkScene(), landmarkViewpoints());
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const enterButton = () => screen.getByRole("button", { name: "Enter VR" });

describe("#384 VR entry control (mocked XR, no headset)", () => {
  it("is an explicit, keyboard-reachable action with a posture choice", async () => {
    const xr = new MockXr();
    render(<VrEntry world={world()} xr={xr} origin={{ viewpointId: "vp-north" }} />);
    await settle();
    expect(xr.requests).toBe(0);
    expect(enterButton().getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(screen.getByRole("radio", { name: "Standing" }));
    enterButton().focus();
    await act(async () => { fireEvent.click(enterButton()); });
    expect(xr.requests).toBe(1);
    expect(screen.getByTestId("vr-message").textContent).toBe("In VR");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Exit VR" })); });
    expect(screen.getByTestId("vr-message").textContent).toBe("Back in the desktop review of take take-a");
    expect(document.activeElement).toBe(enterButton());
  });

  it("routes absent XR support to the desktop review", async () => {
    render(<VrEntry world={world()} xr={null} />);
    await settle();
    const b = enterButton();
    expect(b.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(b.getAttribute("aria-describedby")!)!.textContent).toBe("VR isn't available in this browser or on this device; the desktop review stays open.");
    fireEvent.click(b);
    expect(screen.queryByRole("button", { name: "Exit VR" })).toBeNull();
  });

  it("keeps focus on Enter VR after a cancelled or refused request", async () => {
    render(<VrEntry world={world()} xr={new MockXr({ refuse: true })} />);
    await settle();
    enterButton().focus();
    await act(async () => { fireEvent.click(enterButton()); });
    expect(screen.getByTestId("vr-message").textContent).toBe("VR did not start (cancelled or not allowed); the desktop review is unchanged");
    expect(document.activeElement).toBe(enterButton());
  });

  it("warns that distances are not measurements on an estimated floor", async () => {
    render(<VrEntry world={world()} xr={new MockXr({ spaces: ["local"] })} />);
    await settle();
    fireEvent.click(screen.getByRole("radio", { name: "Standing" }));
    await act(async () => { fireEvent.click(enterButton()); });
    expect(screen.getByTestId("vr-message").textContent).toBe("In VR. The floor height is estimated, so distances are not measurements.");
  });

  it("returns to the originating frozen review when the runtime ends VR", async () => {
    const xr = new MockXr();
    render(<VrEntry world={world()} xr={xr} origin={{ stopId: "stop-a" }} />);
    await settle();
    await act(async () => { fireEvent.click(enterButton()); });
    await act(async () => { await xr.last.end(); });
    expect(screen.getByTestId("vr-message").textContent).toBe("Back in the desktop review of take take-a");
    expect(document.activeElement).toBe(enterButton());
    expect(xr.last.listenerCount).toBe(0);
  });

  it("releases a session granted after entry was cancelled", async () => {
    const session = new MockSession(["local-floor"]);
    let grant!: (session: MockSession) => void;
    const pending = new Promise<MockSession>(resolve => { grant = resolve; });
    render(<VrEntry world={world()} xr={{ isSessionSupported: async () => true, requestSession: () => pending }} />);
    await settle();
    fireEvent.click(enterButton());
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel VR entry" })); });
    await act(async () => { grant(session); await pending; });
    expect(session.ended).toBe(true);
    expect(session.listenerCount).toBe(0);
    expect(document.activeElement).toBe(enterButton());
  });
});
