/**
 * Orphan list: one row per flagged note with its orphan kinds and counts.
 */

import type { JSX } from "preact";
import type { OrphanReport } from "@orphanote/core";

const KIND_LABELS: Record<string, string> = {
  "no-inbound": "no inbound",
  "no-outbound": "no outbound",
  isolated: "isolated",
  "alias-only": "alias-only",
  stub: "stub",
};

export function OrphanList({
  orphans,
  selected,
  onSelect,
}: {
  orphans: readonly OrphanReport[];
  selected: string | null;
  onSelect: (path: string) => void;
}): JSX.Element {
  if (orphans.length === 0) {
    return <p class="empty">No orphan notes — every note is linked. 🎉</p>;
  }
  return (
    <ul class="orphan-list">
      {orphans.map((o) => (
        <li key={o.path}>
          <button
            type="button"
            class={o.path === selected ? "orphan-row selected" : "orphan-row"}
            onClick={() => onSelect(o.path)}
          >
            <span class="orphan-path">{o.path}</span>
            <span class="orphan-kinds">
              {o.kinds.map((k) => (
                <span key={k} class="badge">
                  {KIND_LABELS[k] ?? k}
                </span>
              ))}
            </span>
            <span class="orphan-stats">
              in={o.inbound} out={o.outbound} {o.sizeBytes}B
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}