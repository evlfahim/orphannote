/**
 * Diff preview renderer: unified-diff-style lines with +/- coloring.
 */

import type { JSX } from "preact";

export function DiffView({ lines }: { lines: readonly string[] }): JSX.Element {
  if (lines.length === 0) {
    return <p class="diff-empty">No changes.</p>;
  }
  return (
    <pre class="diff">
      {lines.map((line, i) => {
        let cls = "diff-ctx";
        if (line.startsWith("+")) cls = "diff-add";
        else if (line.startsWith("-")) cls = "diff-del";
        else if (line.startsWith("@@")) cls = "diff-hunk";
        else if (line.startsWith("---") || line.startsWith("+++")) cls = "diff-file";
        return (
          <div key={i} class={cls}>
            {line}
          </div>
        );
      })}
    </pre>
  );
}