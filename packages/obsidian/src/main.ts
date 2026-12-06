/**
 * @orphanote/obsidian — plugin entry point.
 *
 * A thin shell over the pure core: an ObsidianVaultAdapter over the Vault/TFile
 * API, a 'Find orphan notes' command, and a modal that reuses core
 * `suggest`/`applyLink`. All the logic lives in @orphanote/core; this package
 * only wires Obsidian's APIs to it.
 */

import { Notice, Plugin, TFile } from "obsidian";
import { loadConfig, UndoJournal } from "@orphanote/core";
import { ObsidianVaultAdapter } from "./vault.js";
import { OrphanNoteModal } from "./modal.js";

export default class OrphanNotePlugin extends Plugin {
  /** Shared undo journal so 'Undo last link' works across modal sessions. */
  private readonly journal = new UndoJournal();

  override async onload(): Promise<void> {
    this.addCommand({
      id: "find-orphan-notes",
      name: "Find orphan notes",
      callback: () => {
        void this.openFinder();
      },
    });
    this.addCommand({
      id: "undo-last-link",
      name: "Undo last link",
      callback: () => {
        void this.undoLast();
      },
    });
  }

  override onunload(): void {
    this.journal.clear();
  }

  /** Index the vault and open the orphan finder modal. */
  private async openFinder(): Promise<void> {
    const config = await this.loadConfig();
    const adapter = new ObsidianVaultAdapter(this.app.vault, this.app.metadataCache);
    new OrphanNoteModal({ app: this.app, adapter, config, journal: this.journal }).open();
  }

  /** Restore the most recent applied link through the shared journal. */
  private async undoLast(): Promise<void> {
    if (this.journal.size === 0) {
      new Notice("OrphanNote: nothing to undo.");
      return;
    }
    const adapter = new ObsidianVaultAdapter(this.app.vault, this.app.metadataCache);
    try {
      const restored = await this.journal.undo(adapter, 1);
      new Notice(`OrphanNote: restored ${restored.join(", ")}`);
    } catch (err) {
      new Notice(`OrphanNote: undo failed — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Load `.orphanrc.json` from the vault root when present; fall back to the
   * core defaults on a missing or malformed config.
   */
  private async loadConfig(): Promise<ReturnType<typeof loadConfig>> {
    try {
      const file = this.app.vault.getAbstractFileByPath(".orphanrc.json");
      if (file instanceof TFile) {
        const raw = await this.app.vault.read(file);
        return loadConfig(raw);
      }
    } catch {
      // Fall through to defaults below.
    }
    return loadConfig(null);
  }
}