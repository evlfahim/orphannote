/**
 * @orphanote/obsidian — plugin entry point.
 *
 * Step 11 wires this up: a VaultAdapter over Obsidian's Vault/TFile API, a
 * 'Find orphan notes' command, and a modal reusing core suggest/applyLink.
 * For now this is a minimal, valid plugin shell so the package builds.
 */

import { Notice, Plugin } from "obsidian";
import { VERSION } from "@orphanote/core";

export default class OrphanNotePlugin extends Plugin {
  override async onload(): Promise<void> {
    this.addCommand({
      id: "find-orphan-notes",
      name: "Find orphan notes",
      callback: () => {
        new Notice(`OrphanNote v${VERSION}: full orphan finder lands in a later step.`);
      },
    });
  }

  override onunload(): void {
    // nothing to clean up yet
  }
}