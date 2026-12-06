/**
 * OrphanNote modal: the 'Find orphan notes' UI.
 *
 * Reuses the core pipeline end to end: `indexVault` -> `findOrphans` (via the
 * index) -> `suggest` -> `applyLink`, rendered as a list of orphan notes with
 * ranked, explainable link candidates. Each candidate row shows the score,
 * the reason strings, and a one-click "Link" button that applies the link
 * through the Obsidian vault adapter and records an undo entry.
 */

import { ButtonComponent, Modal, Notice, DropdownComponent, TFile, type App } from "obsidian";
import {
  applyLink,
  indexVault,
  loadConfig,
  makeIgnorePredicate,
  suggest,
  UndoJournal,
  type ApplyStrategy,
  type Candidate,
  type OrphanReport,
  type VaultAdapter,
  type VaultIndex,
} from "@orphanote/core";

/** Strategies offered in the modal's selector. */
const STRATEGIES: ApplyStrategy[] = ["inline", "section", "frontmatter"];

/** How many candidates to show per orphan note. */
const CANDIDATES_PER_ORPHAN = 5;

export interface OrphanNoteModalOptions {
  app: App;
  adapter: VaultAdapter;
  /** Merged OrphanNote config (from `.orphanrc.json` or defaults). */
  config: ReturnType<typeof loadConfig>;
  /** Undo journal shared across modal sessions. */
  journal: UndoJournal;
}

/**
 * The orphan finder modal. Opens with a spinner, then renders one section per
 * orphan note: its kinds, and up to five ranked candidates with reasons and a
 * one-click Link button.
 */
export class OrphanNoteModal extends Modal {
  private readonly adapter: VaultAdapter;
  private readonly config: OrphanNoteModalOptions["config"];
  private readonly journal: UndoJournal;

  constructor(options: OrphanNoteModalOptions) {
    super(options.app);
    this.adapter = options.adapter;
    this.config = options.config;
    this.journal = options.journal;
    this.modalEl.addClass("orphanote-modal");
  }

  override async onOpen(): Promise<void> {
    this.titleEl.setText("OrphanNote — find orphan notes");
    this.contentEl.setText("Indexing vault…");

    let index: VaultIndex;
    try {
      index = await indexVault(this.adapter, {
        rules: this.config.orphan,
        isIgnored: makeIgnorePredicate(this.config.ignore),
      });
    } catch (err) {
      this.contentEl.setText(`Indexing failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    this.render(index);
  }

  /* ---------------------------------------------------------------- */
  /* Rendering                                                         */
  /* ---------------------------------------------------------------- */

  private render(index: VaultIndex): void {
    this.contentEl.empty();
    if (index.orphans.length === 0) {
      const p = this.contentEl.createEl("p");
      p.setText("No orphan notes found — every note has links in and out. 🎉");
      return;
    }

    const summary = this.contentEl.createEl("p", { cls: "orphanote-summary" });
    summary.setText(
      `${index.orphans.length} orphan note${index.orphans.length === 1 ? "" : "s"} found. ` +
        `Link a candidate with one click; changes are undoable.`,
    );

    for (const orphan of index.orphans) {
      this.renderOrphan(index, orphan);
    }

    this.renderUndoButton();
  }

  private renderOrphan(index: VaultIndex, orphan: OrphanReport): void {
    const section = this.contentEl.createEl("section", { cls: "orphanote-orphan" });

    const heading = section.createEl("h3");
    heading.setText(orphan.path);
    heading.createEl("span", {
      cls: "orphanote-kinds",
      text: orphan.kinds.map((k) => k.replace("-", " ")).join(", "),
    });

    const candidates = suggest(index, {
      sources: [orphan.path],
      minScore: this.config.minScore,
      limitPerSource: CANDIDATES_PER_ORPHAN,
    });

    if (candidates.length === 0) {
      section.createEl("p", { cls: "orphanote-reason", text: "No candidates above the minimum score." });
      return;
    }

    const strategyRow = section.createEl("div", { cls: "orphanote-strategy-row" });
    strategyRow.appendText("Strategy: ");
    const select = new DropdownComponent(strategyRow);
    select.selectEl.addClass("orphanote-strategy");
    for (const strategy of STRATEGIES) {
      select.addOption(strategy, strategy);
    }

    const list = section.createEl("ul", { cls: "orphanote-candidates" });
    for (const candidate of candidates) {
      this.renderCandidate(list, candidate, select);
    }
  }

  private renderCandidate(list: HTMLElement, candidate: Candidate, strategySelect: DropdownComponent): void {
    const item = list.createEl("li", { cls: "orphanote-candidate" });

    const row = item.createEl("div", { cls: "orphanote-candidate-row" });
    const label = row.createEl("span", { cls: "orphanote-target" });
    label.setText(`[[${candidate.target}]]`);
    label.setAttr("title", "Open the suggested target");
    label.addEventListener("click", () => {
      void this.openNote(candidate.target);
    });

    const score = row.createEl("span", {
      cls: "orphanote-score",
      text: `${Math.round(candidate.score.total * 100)}%`,
    });
    score.setAttr("title", Object.entries(candidate.score.components)
      .map(([name, value]) => `${name}: ${value.toFixed(2)}`)
      .join("\n"));

    const button = new ButtonComponent(row);
    button.setClass("orphanote-link-button").setButtonText("Link");
    button.buttonEl.addEventListener("click", () => {
      void this.applyCandidate(candidate, strategySelect.getValue() as ApplyStrategy, button);
    });

    const reasons = item.createEl("div", { cls: "orphanote-reason" });
    reasons.setText(candidate.score.reasons.join(" · ") || "weak signal");
  }

  private renderUndoButton(): void {
    if (this.journal.size === 0) return;
    const row = this.contentEl.createEl("div", { cls: "orphanote-undo-row" });
    const button = new ButtonComponent(row);
    button
      .setClass("orphanote-undo-button")
      .setButtonText(`Undo last link (${this.journal.size} recorded)`);
    button.buttonEl.addEventListener("click", () => {
      void this.undoLast(button);
    });
  }

  /* ---------------------------------------------------------------- */
  /* Actions                                                           */
  /* ---------------------------------------------------------------- */

  /** Apply one candidate through the core applier and write via the adapter. */
  private async applyCandidate(
    candidate: Candidate,
    strategy: ApplyStrategy,
    button: ButtonComponent,
  ): Promise<void> {
    button.setDisabled(true);
    try {
      const before = await this.adapter.readFile(candidate.source);
      const result = applyLink(candidate.source, before, candidate.target, {
        strategy,
        frontmatterField: this.config.frontmatterField,
      });
      await this.adapter.writeFile(candidate.source, result.patched);
      this.journal.record(result.undo);
      new Notice(`OrphanNote: linked ${candidate.source} → ${candidate.target}`);
      button.setButtonText("Linked ✓");
    } catch (err) {
      button.setDisabled(false);
      new Notice(`OrphanNote: apply failed — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Restore the last applied link through the shared undo journal. */
  private async undoLast(button: ButtonComponent): Promise<void> {
    button.setDisabled(true);
    try {
      const restored = await this.journal.undo(this.adapter, 1);
      new Notice(`OrphanNote: restored ${restored.join(", ") || "(nothing)"}`);
      // Re-render so the undo button count and candidate lists stay truthful.
      const index = await indexVault(this.adapter, {
        rules: this.config.orphan,
        isIgnored: makeIgnorePredicate(this.config.ignore),
      });
      this.render(index);
    } catch (err) {
      button.setDisabled(false);
      new Notice(`OrphanNote: undo failed — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Open a vault note in the active leaf. */
  private async openNote(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      const leaf = this.app.workspace.getLeaf(false);
      await leaf.openFile(file);
    }
  }
}