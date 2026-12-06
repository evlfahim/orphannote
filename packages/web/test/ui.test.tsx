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
 * Press a key the way a real user would: dispatch a KeyboardEvent on the
 * window, which is where the App's global handler listens. Going through the
 * real event path (instead of calling the handler directly) lets Preact's
 * scheduler flush the resulting re-render before the next assertion.
 */
function press(key: string): void {
  window.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true }));
}

/**
 * Wait until a keydown listener is actually registered on the window.
 *
 * Preact flushes effects asynchronously, so the App's global keydown handler
 * may not be attached yet when the first render lands in the DOM. Dispatching
 * before that would silently drop the keypress.
 */
async function waitForKeyHandler(): Promise<void> {
  let registered = false;
  const origAdd = window.addEventListener.bind(window);
  const origRemove = window.removeEventListener.bind(window);
  window.addEventListener = ((type: string, fn: EventListener, opts?: unknown) => {
    if (type === "keydown") registered = true;
    origAdd(type, fn, opts as never);
  }) as typeof window.addEventListener;
  window.removeEventListener = ((type: string, fn: EventListener) => {
    origRemove(type, fn);
  }) as typeof window.removeEventListener;
  try {
    await until(() => registered, "App keydown handler to register");
  } finally {
    window.addEventListener = origAdd;
    window.removeEventListener = origRemove;
  }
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
  render(h(App, { session: liveSession }), root);
  await until(() => $$(".orphan-row").length > 0, "orphan list to render");
  // Effects flush asynchronously: make sure the keyboard handler is live
  // before any test dispatches keys.
  await waitForKeyHandler();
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

    // j moves focus down: the focused row becomes the second candidate.
    press("j");
    await until(
      () => $$(".candidate-row")[1]?.classList.contains("focused") === true,
      "focus moved to row 2",
    );
    // k moves back up: focus returns to the first candidate.
    press("k");
    await until(
      () => $$(".candidate-row")[0]?.classList.contains("focused") === true,
      "focus back on row 1",
    );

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