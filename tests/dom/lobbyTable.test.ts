// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/app/app";
import type { RoomInfo } from "../../src/multiplayer/protocol";

/**
 * The lobby deployment table is a mirror of server state, so these tests drive
 * it the way the socket does: by handing the room payload to the handler the
 * OnlineClient would call.
 */

function mount(): { app: App; root: HTMLElement } {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById("app") as HTMLElement;
  const app = new App(root);
  return { app, root };
}

function roomInfo(overrides: Partial<RoomInfo> = {}): RoomInfo {
  return {
    code: "ABC123",
    hostPlayerId: 0,
    practice: false,
    fogMode: "los",
    mapId: "dust-basin",
    maxPlayers: 4,
    canStart: true,
    viewerPlayerId: 0,
    players: [
      { playerId: 0, name: "Havoc", team: 0, spawnSlot: 0, isBot: false, connected: true },
      { playerId: 1, name: "Marshal AI", team: 1, spawnSlot: 1, isBot: true, connected: true }
    ],
    ...overrides
  };
}

describe("lobby deployment table", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders every room commander with a coloured spawn number", () => {
    const { app, root } = mount();
    app.showLobby();
    const apply = (app as unknown as { lobbyRoom: { apply: (info: RoomInfo) => void } | null }).lobbyRoom;
    expect(apply).toBeTruthy();
    apply!.apply(roomInfo());

    const rows = [...root.querySelectorAll(".deploy-row:not(.deploy-head)")];
    expect(rows).toHaveLength(2);
    // Host is "Crimson 1", the AI is "Teal 2" — table order is alphabetical.
    expect(rows[0].querySelector(".deploy-cell-name")?.textContent).toContain("Havoc");
    expect(rows[0].querySelector(".deploy-number")?.textContent).toBe("1");
    expect(rows[1].querySelector(".deploy-cell-name")?.textContent).toContain("Marshal AI");
    expect(rows[1].querySelector(".deploy-number")?.textContent).toBe("2");
    expect(root.querySelector(".room-code-big")?.textContent).toBe("ABC123");
  });

  it("gives the host editable selects and a start button", () => {
    const { app, root } = mount();
    app.showLobby();
    const lobby = (app as unknown as { lobbyRoom: { apply: (info: RoomInfo) => void } | null }).lobbyRoom;
    lobby!.apply(roomInfo());

    // Every row is editable for the host.
    expect(root.querySelectorAll(".deploy-team-select").length).toBe(2);
    expect(root.querySelectorAll(".deploy-slot-select").length).toBe(2);
    expect(root.querySelector(".deploy-footer")?.textContent).toContain("ADD AI");

    const start = [...root.querySelectorAll<HTMLButtonElement>(".room-actions button")].find((button) =>
      button.textContent?.includes("START MATCH")
    )!;
    expect(start.disabled).toBe(false);
  });

  it("locks a guest out of every edit", () => {
    const { app, root } = mount();
    app.showLobby();
    const lobby = (app as unknown as { lobbyRoom: { apply: (info: RoomInfo) => void } | null }).lobbyRoom;
    lobby!.apply(roomInfo({ viewerPlayerId: 1 }));

    // A guest sees who is where but gets text, not selects.
    expect(root.querySelectorAll(".deploy-team-select")).toHaveLength(0);
    expect(root.querySelectorAll(".deploy-slot-select")).toHaveLength(0);
    expect(root.querySelector(".deploy-footer")?.textContent).not.toContain("ADD AI");
    expect(root.querySelector(".deploy-footer")?.textContent).not.toContain("REMOVE");

    const start = [...root.querySelectorAll<HTMLButtonElement>(".room-actions button")].find((button) =>
      button.textContent?.includes("START MATCH")
    )!;
    expect(start.disabled).toBe(true);
    expect(root.querySelector(".room-copy")?.textContent).toContain("Waiting for the host");
  });

  it("won't offer a start while a side is empty", () => {
    const { app, root } = mount();
    app.showLobby();
    const lobby = (app as unknown as { lobbyRoom: { apply: (info: RoomInfo) => void } | null }).lobbyRoom;
    lobby!.apply(
      roomInfo({
        canStart: false,
        players: [
          { playerId: 0, name: "Havoc", team: 0, spawnSlot: 0, isBot: false, connected: true },
          { playerId: 1, name: "Marshal AI", team: 0, spawnSlot: 1, isBot: true, connected: true }
        ]
      })
    );
    const start = [...root.querySelectorAll<HTMLButtonElement>(".room-actions button")].find((button) =>
      button.textContent?.includes("START MATCH")
    )!;
    expect(start.disabled).toBe(true);
  });
});
