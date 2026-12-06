/**
 * OrphanNote web UI: orphan list, ranked candidates with reasons, diff
 * preview, one-click link, and keyboard accept/skip.
 *
 * Everything runs locally against an in-memory vault (the demo vault by
 * default) using the pure @orphanote/core engine — no network calls.
 */

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import type { ApplyStrategy } from "@orphanote/core";
import { Session, type CandidateView, type SessionState } from "./session.js";
import { VERSION } from "@orphanote/core";
import { OrphanList } from "./components/OrphanList.js";
import { CandidateList } from "./components/CandidateList.js";
import { DiffView } from "./components/DiffView.js";

const STRATEGIES: readonly ApplyStrategy[] = ["inline", "section", "frontmatter"];

interface Status {
  message: string;
  kind: "info" | "ok" | "error";
}

export function App({ session: provided }: { session?: Session } = {}): JSX.Element {
  const [session, setSession] = useState<Session | null>(provided ?? null);
  const [state, setState] = useState<SessionState | null>(() => provided?.state() ?? null);
  const [selected, setSelected] = useState<string | null>(() => provided?.state().sources[0] ?? null);
  const [focused, setFocused] = useState(0);
  const [strategy, setStrategy] = useState<ApplyStrategy | null>(null);
  const [diff, setDiff] = useState<string[]>([]);
  const [status, setStatus] = useState<Status>({ message: "", kind: "info" });
  const [bootError, setBootError] = useState<string | null>(null);

  // Boot: build the session against the in-memory demo vault (unless one was
  // provided, e.g. by tests). A failing boot (e.g. a missing vault directory)
  // is surfaced as an error banner instead of leaving the UI stuck.
  useEffect(() => {
    if (provided) return;
    let cancelled = false;
    void Session.create()
      .then((s) => {
        if (cancelled) return;
        const next = s.state();
        setSession(s);
        setState(next);
        setSelected(next.sources[0] ?? null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setBootError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const views = useMemo(
    () => (session && selected ? (session.state().bySource.get(selected) ?? []) : []),
    [session, selected, state],
  );

  const refresh = (): void => {
    if (!session) return;
    const next = session.state();
    setState(next);
    setSelected((prev) => (prev !== null && next.bySource.has(prev) ? prev : (next.sources[0] ?? null)));
    setFocused(0);
  };

  // Load the diff preview for the focused candidate (and strategy override).
  useEffect(() => {
    let cancelled = false;
    const view = views[focused];
    if (!session || !view) {
      setDiff([]);
      return;
    }
    void session
      .preview(view.candidate, strategy ?? undefined)
      .then((lines) => {
        if (!cancelled) setDiff(lines);
      })
      .catch((err: unknown) => {
        if (!cancelled) setStatus({ message: `preview failed: ${String(err)}`, kind: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [session, views, focused, strategy]);

  const accept = async (view: CandidateView): Promise<void> => {
    if (!session) return;
    try {
      await session.apply(view.candidate, strategy ?? undefined);
      view.accepted = true;
      setStatus({ message: `Linked ${view.candidate.target} into ${view.candidate.source}.`, kind: "ok" });
      refresh();
    } catch (err) {
      setStatus({ message: `apply failed: ${String(err)}`, kind: "error" });
    }
  };

  const skip = (view: CandidateView): void => {
    view.skipped = true;
    setFocused((f) => Math.min(f + 1, Math.max(0, views.length - 1)));
  };

  const undo = async (): Promise<void> => {
    if (!session) return;
    try {
      const restored = await session.undo();
      setStatus({
        message: restored.length > 0 ? `Undid last link (${restored.join(", ")}).` : "Nothing to undo.",
        kind: "info",
      });
      refresh();
    } catch (err) {
      setStatus({ message: `undo failed: ${String(err)}`, kind: "error" });
    }
  };

  // Refs keep the keyboard handler's closure current without re-registering
  // the listener on every render: one stable handler for the app's lifetime.
  const viewsRef = useRef<readonly CandidateView[]>([]);
  const focusedRef = useRef(0);
  const acceptRef = useRef<(view: CandidateView) => void>(() => {});
  const skipRef = useRef<(view: CandidateView) => void>(() => {});
  viewsRef.current = views;
  focusedRef.current = focused;
  acceptRef.current = (view) => void accept(view);
  skipRef.current = skip;

  // Keyboard: a = accept focused, s = skip focused, j/↓ = next, k/↑ = prev.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      const currentViews = viewsRef.current;
      const view = currentViews[focusedRef.current];
      switch (e.key) {
        case "a":
          if (view && !view.accepted && !view.skipped) acceptRef.current(view);
          break;
        case "s":
          if (view && !view.skipped) skipRef.current(view);
          break;
        case "j":
        case "ArrowDown":
          setFocused((f) => Math.min(f + 1, Math.max(0, currentViews.length - 1)));
          break;
        case "k":
        case "ArrowUp":
          setFocused((f) => Math.max(f - 1, 0));
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const orphanCount = state?.orphans.length ?? 0;
  const candidateCount = state ? [...state.bySource.values()].reduce((n, list) => n + list.length, 0) : 0;

  if (!session || !state) {
    return (
      <main class="app">
        <header>
          <h1>OrphanNote</h1>
          {bootError !== null ? (
            <p class="error-banner" role="alert">
              Vault error: {bootError}
            </p>
          ) : (
            <p class="subtitle">Indexing the demo vault…</p>
          )}
        </header>
      </main>
    );
  }

  return (
    <main class="app">
      <header>
        <h1>OrphanNote</h1>
        <p class="subtitle">
          Local-first orphan note finder — core v{VERSION}. {orphanCount} orphan
          {orphanCount === 1 ? "" : "s"}, {candidateCount} candidate
          {candidateCount === 1 ? "" : "s"}. Keys: <kbd>a</kbd> link,{" "}
          <kbd>s</kbd> skip, <kbd>j</kbd>/<kbd>k</kbd> move.
        </p>
        <div class="toolbar">
          <label>
            Strategy{" "}
            <select
              value={strategy ?? ""}
              onChange={(e) => setStrategy(((e.target as HTMLSelectElement).value || null) as ApplyStrategy | null)}
            >
              <option value="">per-folder default</option>
              {STRATEGIES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => void undo()} disabled={state.appliedCount === 0}>
            Undo last link
          </button>
          <span class={`status ${status.kind}`}>{status.message}</span>
        </div>
      </header>

      <section class="pane orphans-pane">
        <h2>Orphan notes</h2>
        <OrphanList
          orphans={state.orphans}
          selected={selected}
          onSelect={(p) => {
            setSelected(p);
            setFocused(0);
          }}
        />
      </section>

      <section class="pane candidates-pane">
        <h2>Candidates {selected ? `for ${selected}` : ""}</h2>
        <CandidateList
          views={views}
          focused={focused}
          onFocus={setFocused}
          onAccept={(v) => void accept(v)}
          onSkip={skip}
        />
      </section>

      <section class="pane diff-pane">
        <h2>Diff preview</h2>
        <DiffView lines={diff} />
      </section>
    </main>
  );
}