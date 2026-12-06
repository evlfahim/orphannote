/**
 * Ranked candidate list for one source note: score, reasons, strategy, and
 * accept/skip buttons. The currently focused candidate is highlighted; the
 * parent handles keyboard accept/skip.
 */

import type { JSX } from "preact";
import type { CandidateView } from "../session.js";

export function CandidateList({
  views,
  focused,
  onFocus,
  onAccept,
  onSkip,
}: {
  views: readonly CandidateView[];
  focused: number;
  onFocus: (index: number) => void;
  onAccept: (view: CandidateView) => void;
  onSkip: (view: CandidateView) => void;
}): JSX.Element {
  if (views.length === 0) {
    return <p class="empty">No candidates above the minimum score.</p>;
  }
  return (
    <ul class="candidate-list">
      {views.map((view, i) => {
        const c = view.candidate;
        const state = view.accepted ? "accepted" : view.skipped ? "skipped" : "";
        return (
          <li key={`${c.source}->${c.target}`} class={`candidate-row ${state} ${i === focused ? "focused" : ""}`}>
            <button type="button" class="candidate-main" onClick={() => onFocus(i)}>
              <span class="candidate-target">{c.target}</span>
              <span class="candidate-score" title={`components: ${JSON.stringify(c.score.components)}`}>
                {c.score.total.toFixed(2)}
              </span>
              <span class="candidate-strategy">{c.strategy}</span>
            </button>
            {c.score.reasons.length > 0 && (
              <ul class="reasons">
                {c.score.reasons.map((r, j) => (
                  <li key={j}>{r}</li>
                ))}
              </ul>
            )}
            <span class="candidate-actions">
              <button type="button" class="accept" disabled={view.accepted} onClick={() => onAccept(view)}>
                {view.accepted ? "linked ✓" : "link (a)"}
              </button>
              <button type="button" class="skip" disabled={view.skipped} onClick={() => onSkip(view)}>
                {view.skipped ? "skipped" : "skip (s)"}
              </button>
            </span>
          </li>
        );
      })}
    </ul>
  );
}