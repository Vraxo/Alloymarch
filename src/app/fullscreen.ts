/**
 * Fullscreen helpers. The battle HUD and the settings page both offer the same
 * toggle, and the HUD also binds Alt+Enter so the commander never has to hunt
 * through browser menus mid-match.
 */

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

export function fullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export function isFullscreen(): boolean {
  return fullscreenElement() !== null;
}

export async function enterFullscreen(target: HTMLElement = document.documentElement): Promise<void> {
  if (isFullscreen()) return;
  const element = target as FullscreenElement;
  const request = element.requestFullscreen?.bind(element) ?? element.webkitRequestFullscreen?.bind(element);
  if (!request) return;
  try {
    await request();
  } catch {
    // Fullscreen can be denied by browser policy; the button simply does
    // nothing rather than throwing out of a pointer handler.
  }
}

export async function exitFullscreen(): Promise<void> {
  if (!isFullscreen()) return;
  const doc = document as FullscreenDocument;
  const exit = doc.exitFullscreen?.bind(doc) ?? doc.webkitExitFullscreen?.bind(doc);
  if (!exit) return;
  try {
    await exit();
  } catch {
    // Ignore a concurrent browser-initiated exit.
  }
}

export async function toggleFullscreen(target: HTMLElement = document.documentElement): Promise<boolean> {
  if (isFullscreen()) {
    await exitFullscreen();
    return false;
  }
  await enterFullscreen(target);
  return isFullscreen();
}
