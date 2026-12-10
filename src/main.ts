import "./app/styles.css";
import { App } from "./app/app";
import { parseCaptureFlag } from "./app/captureFlag";

const root = document.getElementById("app");
if (!root) throw new Error("Missing #app root");

const app = new App(root);
app.showHome();

declare global {
  interface Window {
    alloymarch?: App;
  }
}

// Exposed for smoke tests and debugging from the console.
window.alloymarch = app;

/**
 * Frame capture, loaded only when the URL asks for it.
 *
 * `?perfCapture=scripted|manual` is a development tool, not a feature. The
 * dynamic import keeps it in its own chunk: a normal session never fetches the
 * capture module, and the branch costs one small parse at boot.
 */
if (parseCaptureFlag(window.location.search)) {
  void import("./app/perfCapture").then(({ maybeStartCapture }) => {
    maybeStartCapture({
      startCaptureBattle: (config, onFrame) => app.startCaptureBattle(config, onFrame),
      returnHome: () => app.showHome()
    });
  });
}
