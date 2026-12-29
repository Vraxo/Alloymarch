// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { hideModal, showModal } from "../../src/app/modalPanel";

/**
 * The shared modal shell behind the pause menu, the results screen and the
 * confirmation dialogs. The rules tested here are the ones a caller cannot see from
 * the outside and would otherwise each rediscover: how the panel is classed, that
 * rebuilding replaces rather than accumulates, and exactly which click counts as
 * "dismissed by clicking outside".
 */

function overlay(): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const node = document.createElement("div");
  node.className = "overlay-screen hidden";
  host.appendChild(node);
  return node;
}

describe("showModal", () => {
  it("reveals a hidden overlay and builds the standard panel", () => {
    const host = overlay();
    showModal(host, { className: "pause-panel", tag: "FIELD PAUSE", title: "BATTLE PAUSED", copy: "Esc to resume." });
    expect(host.classList.contains("hidden")).toBe(false);
    const panel = host.querySelector(".modal-panel");
    expect(panel?.classList.contains("pause-panel")).toBe(true);
    expect(panel?.querySelector(".modal-tag")?.textContent).toBe("FIELD PAUSE");
    expect(panel?.querySelector(".modal-title")?.textContent).toBe("BATTLE PAUSED");
    expect(panel?.querySelectorAll("p")).toHaveLength(1);
  });

  it("replaces the previous panel instead of stacking a second one", () => {
    const host = overlay();
    showModal(host, { tag: "A", title: "first" });
    showModal(host, { tag: "B", title: "second" });
    expect(host.querySelectorAll(".modal-panel")).toHaveLength(1);
    expect(host.querySelector(".modal-title")?.textContent).toBe("second");
  });

  it("omits the copy line and the action row when there are none", () => {
    const host = overlay();
    showModal(host, { tag: "ASK", title: "Confirm" });
    expect(host.querySelector(".modal-copy")).toBeNull();
    expect(host.querySelector("button")).toBeNull();
  });

  it("lays a list out as one wide button per action, and a footer as a row", () => {
    const host = overlay();
    showModal(host, {
      tag: "FIELD PAUSE",
      title: "list",
      actionLayout: "list",
      actions: [
        { label: "RESUME", className: "primary-button", onClick: () => {} },
        { label: "SETTINGS", className: "ghost-button", onClick: () => {} }
      ]
    });
    const list = host.querySelector(".pause-actions");
    expect(list).not.toBeNull();
    // A pause list is not a footer row: the shared class would give it the wrong layout.
    expect(list?.classList.contains("modal-actions")).toBe(false);
    expect([...list!.querySelectorAll("button")].map((node) => node.textContent)).toEqual(["RESUME", "SETTINGS"]);
    for (const button of list!.querySelectorAll("button")) {
      expect(button.getAttribute("type")).toBe("button");
    }

    showModal(host, {
      tag: "MISSION",
      title: "footer",
      actions: [{ label: "RETURN TO COMMAND", className: "ghost-button", onClick: () => {} }]
    });
    expect(host.querySelector(".pause-actions")).toBeNull();
    expect(host.querySelector(".modal-actions.modal-actions-stacked")).not.toBeNull();
  });

  it("passes dataset hooks, disabled state and titles through to the button", () => {
    const host = overlay();
    showModal(host, {
      tag: "ASK",
      title: "Confirm",
      actions: [{ label: "NO", className: "ghost-button", dataset: { action: "pause-back" }, title: "Go back", disabled: true, onClick: () => {} }]
    });
    const button = host.querySelector("button")!;
    expect(button.dataset.action).toBe("pause-back");
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("Go back");
    expect(button.textContent).toBe("NO");
  });

  it("fires an action once per click and keeps content ahead of the buttons", () => {
    const host = overlay();
    const onClick = vi.fn();
    showModal(host, {
      tag: "ASK",
      title: "Confirm",
      content: [Object.assign(document.createElement("div"), { className: "results-table" })],
      actions: [{ label: "GO", className: "primary-button", onClick }]
    });
    host.querySelector("button")!.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    const panel = host.querySelector(".modal-panel")!;
    const children = [...panel.children].map((node) => node.className);
    expect(children.indexOf("results-table")).toBeLessThan(children.findIndex((name) => name.startsWith("modal-actions")));
  });
});

describe("backdrop dismissal", () => {
  it("dismisses only when the click lands on the dimmed field itself", () => {
    const host = overlay();
    const onBackdrop = vi.fn();
    showModal(host, { tag: "FIELD PAUSE", title: "BATTLE PAUSED", onBackdrop });
    host.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onBackdrop).toHaveBeenCalledTimes(1);
  });

  it("ignores a click on the panel, so dragging a slider never closes the menu", () => {
    const host = overlay();
    const onBackdrop = vi.fn();
    showModal(host, {
      tag: "FIELD PAUSE",
      title: "BATTLE PAUSED",
      content: [Object.assign(document.createElement("input"), { className: "pause-slider", type: "range" })],
      onBackdrop
    });
    host.querySelector("input")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    host.querySelector(".modal-title")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onBackdrop).not.toHaveBeenCalled();
  });

  it("does nothing at all when the caller has no backdrop action", () => {
    const host = overlay();
    showModal(host, { tag: "MISSION", title: "VICTORY" });
    expect(host.onclick).toBeNull();
    host.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(host.classList.contains("hidden")).toBe(false);
  });
});

describe("hideModal", () => {
  it("hides the overlay and detaches the backdrop handler", () => {
    const host = overlay();
    const onBackdrop = vi.fn();
    showModal(host, { tag: "FIELD PAUSE", title: "BATTLE PAUSED", onBackdrop });
    hideModal(host);
    expect(host.classList.contains("hidden")).toBe(true);
    expect(host.onclick).toBeNull();
    // A stale handler firing after close would resume or re-open something the
    // commander already left.
    host.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onBackdrop).not.toHaveBeenCalled();
  });
});
