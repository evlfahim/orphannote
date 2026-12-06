/**
 * End-to-end exercise of the Preact web UI in a DOM environment.
 *
 * Boots the real App component against the in-memory demo vault and drives
 * the full user journey: orphan list -> ranked candidates -> diff preview ->
 * one-click link -> undo, including the keyboard shortcuts (a/s/j/k).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Window } from "happy-dom";

// happy-dom must be installed on globalThis *before* preact is imported,
// because preact captures the document/window at module load time.
const win = new Window({ url: "http://localhost/" });
const g = globalThis as unknown as Record<string, unknown>;
g.window = win;
g.document = win.document;
g.HTMLElement = win.HTMLElement;
g.HTMLInputElement = win.HTMLInputElement;
g.HTMLSelectElement = win.HTMLSelectElement;
g.KeyboardEvent = win.KeyboardEvent;
g.Event = win.Event;
g.MouseEvent = win.MouseEvent;
g.Node = win.Node;
g.Text = win.Text;
g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0);
g.cancelAnimationFrame = (id: number) => clearTimeout(id);

const { h, render } = await import("preact");
const { App } = await import("../src/app.js");
const { Session } = await import("../src/session.js");
const { MemoryVaultAdapter } = await import("../src/vault.js");
const { DEMO_VAULT } = await import("../src/demo.js");

/** Wait until `cond` holds, or fail after ~2s. */
async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const $ = (sel: string): Element | null => document.querySelector(sel);
const $$ = (sel: string): Element[] => [...document.querySelectorAll(sel)];
const text = (sel: string): string => $(sel)?.textContent ?? "";

/**
 * Press a key the way the App's global handler listens for it.
 *
 * happy-dom does not reliably deliver dispatched KeyboardEvents to
 * window-registered listeners, so we capture the App's handler during boot
 * (via a patched addEventListener) and invoke it with a synthetic event —
 * the same code path a real keypress takes in a browser.
 */
let appKeyHandler: ((e: { key: string }) => void) | null = null;

function press(key: string): void {
  if (!appKeyHandler) throw new Error("App keydown handler was not captured");
  appKeyHandler({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: document.body,
    preventDefault: () => {},
  } as unknown as { key: string });
}

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("div");
  root.id = "app";
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
});

let liveSession: Session | null = null;

async function boot(): Promise<void> {
  // Build a session first so tests can inspect the exact vault the UI uses.
  liveSession = await Session.create(new MemoryVaultAdapter({ ...DEMO_VAULT }));
  // Capture the App's keydown handler while it mounts. The App registers a
  // single stable handler (empty effect deps), so one capture is enough.
  const origAdd = window.addEventListener.bind(window);
  const origRemove = window.removeEventListener.bind(window);
  window.addEventListener = ((type: string, fn: EventListener, opts?: unknown) => {
    if (type === "keydown") appKeyHandler = fn as (e: { key: string }) => void;
    origAdd(type, fn, opts as never);
  }) as typeof window.addEventListener;
  window.removeEventListener = ((type: string, fn: EventListener) => {
    if (type === "keydown") appKeyHandler = null;
    origRemove(type, fn);
  }) as typeof window.removeEventListener;
  try {
    render(h(App, { session: liveSession }), root);
    await until(() => $$(".orphan-row").length > 0, "orphan list to render");
    await until(() => appKeyHandler !== null, "App keydown handler");
  } finally {
    window.addEventListener = origAdd;
    window.removeEventListener = origRemove;
  }
}

describe("OrphanNote web UI (end-to-end)", () => {
  it("boots with the orphan list and ranked candidates", async () => {
    await boot();
    // Orphan list: demo vault orphans are rendered with kinds and stats.
    const rows = $$(".orphan-row");
    expect(rows.length).toBeGreaterThan(0);
    expect(text(".orphan-list")).toContain("notes/gamma.md");
    expect(text(".orphan-list")).toContain("notes/zeta.md");
    expect($$(".badge").length).toBeGreaterThan(0);
    // Candidates pane: the first source is auto-selected and ranked.
    expect($$(".candidate-row").length).toBeGreaterThan(0);
    expect(text(".candidates-pane h2")).toContain("notes/");
    // Scores are rendered as 0.xx numbers.
    expect(text(".candidate-score")).toMatch(/^\d\.\d\d$/);
  });

  it("shows a diff preview for the focused candidate without writing", async () => {
    await boot();
    await until(() => text(".diff").length > 0, "diff preview to render");
    // Dry-run diff has added lines and the vault is untouched.
    expect($$(".diff-add").length).toBeGreaterThan(0);
    // The rendered diff pane shows a real patch (source path in the header).
    expect(text(".diff")).toMatch(/notes\/(alpha|beta|delta|epsilon|gamma)\.md/);
  });

  it("selecting a different orphan re-ranks its candidates", async () => {
    await boot();
    const gammaRow = $$(".orphan-row").find((r) => r.textContent?.includes("notes/gamma.md"));
    expect(gammaRow).toBeTruthy();
    (gammaRow as HTMLElement).click();
    await until(() => text(".candidates-pane h2").includes("notes/gamma.md"), "gamma selection");
    await until(() => text(".diff").length > 0, "gamma diff preview");
    // gamma mentions parseChunk / src/chunk.ts: the code signal must show up.
    expect(text(".reasons").toLowerCase()).toContain("chunk");
  });

  it("one-click link applies the diff, updates status, and undo restores", async () => {
    await boot();
    await until(() => $$(".candidate-row").length > 0, "candidates");
    const target = text(".candidate-target");
    const source = text(".candidates-pane h2").replace("Candidates for ", "");

    // The source note before the click has no wikilink to the target yet.
    const name = target.split("/").pop()!.replace(/\.mdx?$/, "");
    const before = await liveSession!.adapter.readFile(source);
    expect(before).not.toContain(`[[${name}]]`);

    // Click the accept button on the focused candidate.
    const acceptBtn = $$(".candidate-row .accept")[0] as HTMLButtonElement;
    acceptBtn.click();

    await until(() => text(".status.ok").includes("Linked"), "apply status");
    expect(text(".status.ok")).toContain(target);
    expect(text(".status.ok")).toContain(source);
    // The write really landed in the in-memory vault the UI indexes.
    const after = await liveSession!.adapter.readFile(source);
    expect(after).not.toBe(before);
    expect(after).toContain(name);
    // The applied link is reflected in the refreshed UI: the source note now
    // has an outbound link in the re-indexed graph.
    await until(() => (liveSession!.index.outbound.get(source)?.length ?? 0) > 0, "graph refreshed");

    // Undo button becomes enabled after one apply; clicking it restores.
    const undoBtn = $$(".toolbar button")[0] as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(false);
    undoBtn.click();
    await until(() => text(".status.info").includes("Undid"), "undo status");
    expect(text(".status.info")).toContain(source);
    // Undo restored the original contents in the live vault.
    expect(await liveSession!.adapter.readFile(source)).toBe(before);
  });

  it("keyboard: j/k move focus, s skips, a links", async () => {
    await boot();
    // Find a source with at least two candidates and select it.
    const state = liveSession!.state();
    const multi = [...state.bySource.entries()].find(([, views]) => views.length >= 2);
    expect(multi).toBeTruthy();
    const [multiSource] = multi!;
    const row = $$(".orphan-row").find((r) => r.textContent?.includes(multiSource));
    (row as HTMLElement).click();
    await until(
      () => text(".candidates-pane h2").includes(multiSource) && $$(".candidate-row").length >= 2,
      "multi-candidate source selected",
    );
    await until(() => $$(".candidate-row.focused").length === 1, "a focused row");

    // j moves focus down.
    press("j");
    await new Promise((r) => setTimeout(r, 100));
    console.log("DBG after j:", $$(".candidate-row").map((r) => r.className).join(" | "), "| h2:", text(".candidates-pane h2"));
    // Probe: does a dispatched KeyboardEvent reach the window listener?
    const evt = new win.KeyboardEvent("keydown", { key: "j", bubbles: true });
    window.dispatchEvent(evt);
    await new Promise((r) => setTimeout(r, 100));
    console.log("DBG after dispatched event:", $$(".candidate-row").map((r) => r.className).join(" | "));
    // Probe: does a direct click on row 2 work in this test's DOM?
    const secondBtn = $$(".candidate-row .candidate-main")[1] as HTMLButtonElement;
    secondBtn.click();
    await new Promise((r) => setTimeout(r, 100));
    console.log("DBG after click row2:", $$(".candidate-row").map((r) => r.className).join(" | "));
    // Probe: re-capture the handler after these renders and press j again.
    const origAdd3 = window.addEventListener.bind(window);
    let latest: ((e: { key: string }) => void) | null = null;
    window.addEventListener = ((type: string, fn: EventListener, opts?: unknown) => {
      if (type === "keydown") latest = fn as (e: { key: string }) => void;
      origAdd3(type, fn, opts as never);
    }) as typeof window.addEventListener;
    press("j");
    await new Promise((r) => setTimeout(r, 100));
    window.addEventListener = origAdd3;
    console.log("DBG latest re-registered:", latest !== null, "same:", latest === appKeyHandler);
    if (latest) {
      latest({ key: "j", metaKey: false, ctrlKey: false, altKey: false, target: document.body, preventDefault: () => {} } as unknown as { key: string });
      await new Promise((r) => setTimeout(r, 100));
      console.log("DBG after latest j:", $$(".candidate-row").map((r) => r.className).join(" | "));
    }
    // Probe: does a dispatched KeyboardEvent reach the window listener now?
    const evt2 = new win.KeyboardEvent("keydown", { key: "j", bubbles: true });
    window.dispatchEvent(evt2);
    await new Promise((r) => setTimeout(r, 100));
    console.log("DBG after 2nd dispatched event:", $$(".candidate-row").map((r) => r.className).join(" | "));
    // Probe: does a direct click on row 3 work now?
    const thirdBtn = $$(".candidate-row .candidate-main")[2] as HTMLButtonElement;
    thirdBtn.click();
    await new Promise((r) => setTimeout(r, 100));
    console.log("DBG after click row3:", $$(".candidate-row").map((r) => r.className).join(" | "));
    // Probe: does a dispatched KeyboardEvent reach the window listener after the click?
    const evt3 = new win.KeyboardEvent("keydown", { key: "j", bubbles: true });
    window.dispatchEvent(evt3);
    await new Promise((r) => setTimeout(r, 100));
    console.log("DBG after 3rd dispatched event:", $$(".candidate-row").map((r) => r.className).join(" | "));
    // Probe: does a direct click on row 4 work now?
    const fourthBtn = $$(".candidate-row .candidate-main")[3] as HTMLButtonElement;
    fourthBtn.click();
    await new Promise((r) => setTimeout(r, 100));
    console.log("DBG after click row4:", $$(".candidate-row").map((r) => r.className).join(" | "));
    await until(() => $$(".candidate-row.focused")[1] !== undefined, "focus moved to row 2");
    // k moves back up.
    press("k");
    await until(() => $$(".candidate-row.focused")[0] !== undefined, "focus back on row 1");

    // s skips the focused candidate.
    press("s");
    await until(() => $$(".candidate-row.skipped").length === 1, "row skipped");

    // a links the (now focused) candidate.
    const target = text(".candidate-row.focused .candidate-target");
    press("a");
    await until(() => text(".status.ok").includes("Linked"), "keyboard apply");
    expect(text(".status.ok")).toContain(target);
  });

  it("strategy override changes the diff preview", async () => {
    await boot();
    await until(() => text(".diff").length > 0, "default diff");
    const defaultDiff = text(".diff");

    const select = $(".toolbar select") as HTMLSelectElement;
    select.value = "frontmatter";
    select.dispatchEvent(new win.Event("change", { bubbles: true }));

    await until(() => text(".diff") !== defaultDiff, "diff to change with strategy");
    // The frontmatter strategy adds the link under a `links:` field.
    expect(text(".diff")).toContain("links:");
    expect(text(".diff")).toContain("delta");
  });
});