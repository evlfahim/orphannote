/**
 * Entry point: mounts the OrphanNote App into #app.
 */

import { render } from "preact";
import { App } from "./app.js";

const root = document.getElementById("app");
if (root) {
  render(<App />, root);
}