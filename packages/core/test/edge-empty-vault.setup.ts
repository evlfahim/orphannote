/**
 * happy-dom bootstrap for edge-empty-vault.test.ts.
 *
 * Imported (for its side effects) before preact so that preact captures the
 * happy-dom document/window at module load time — the same pattern as
 * packages/web/test/ui.test.tsx.
 */

import { Window } from "happy-dom";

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
