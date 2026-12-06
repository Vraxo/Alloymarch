import "@fontsource-variable/space-grotesk";
import "./app/styles.css";
import { App } from "./app/app";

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
