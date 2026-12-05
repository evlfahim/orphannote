import { render } from "preact";
import { VERSION } from "@orphanote/core";

function App() {
  return (
    <main>
      <h1>OrphanNote</h1>
      <p>Local-first orphan note finder — core v{VERSION}</p>
      <p>The orphan list, ranked candidates, and one-click linking land in later steps.</p>
    </main>
  );
}

const root = document.getElementById("app");
if (root) {
  render(<App />, root);
}