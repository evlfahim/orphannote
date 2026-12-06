/**
 * Pure session logic for the OrphanNote web UI.
 *
 * Owns the in-memory vault, the core index, the ranked candidates, and the
 * undo journal. Every method is framework-free so it can be unit-tested in a
 * node environment; the Preact components are a thin shell over this class.
 */

import {
  applyCandidates,
  indexVault,
  loadConfig,
  makeIgnorePredicate,
  strategyFor,
  suggest,
  UndoJournal,
  type ApplyStrategy,
  type Candidate,
  type OrphanNoteConfig,
  type VaultAdapter,
  type VaultIndex,
} from "@orphanote/core";
import { MemoryVaultAdapter } from "./vault.js";
import { DEMO_VAULT } from "./demo.js";

/** One ranked candidate plus its UI bookkeeping. */
export interface CandidateView {
  candidate: Candidate;
  /** True once the user accepted (linked) this candidate. */
  accepted: boolean;
  /** True once the user skipped (dismissed) this candidate. */
  skipped: boolean;
}

export interface SessionState {
  /** Orphan notes, sorted by path. */
  orphans: VaultIndex["orphans"];
  /** Candidates grouped by source note path. */
  bySource: Map<string, CandidateView[]>;
  /** Every source path that has at least one visible candidate. */
  sources: string[];
  /** Number of applied (non-dry-run) link actions this session. */
  appliedCount: number;
}

export class Session {
  readonly adapter: VaultAdapter;
  readonly config: OrphanNoteConfig;
  index: VaultIndex;
  private journal = new UndoJournal();
  private appliedCount = 0;

  private constructor(adapter: VaultAdapter, config: OrphanNoteConfig, index: VaultIndex) {
    this.adapter = adapter;
    this.config = config;
    this.index = index;
  }

  /**
   * Build a session: index the vault through the adapter (defaults to the
   * in-memory demo vault) with the loaded config (defaults to core defaults).
   */
  static async create(adapter?: VaultAdapter, config?: OrphanNoteConfig): Promise<Session> {
    const a = adapter ?? new MemoryVaultAdapter(DEMO_VAULT);
    const cfg = config ?? loadConfig(null);
    const index = await indexVault(a, {
      rules: cfg.orphan,
      isIgnored: makeIgnorePredicate(cfg.ignore),
    });
    return new Session(a, cfg, index);
  }

  /** Ranked candidates for the current index, per-folder strategies applied. */
  candidates(): Candidate[] {
    const list = suggest(this.index, { minScore: this.config.minScore });
    for (const c of list) {
      c.strategy = strategyFor(c.source, this.config.strategies, c.strategy);
    }
    return list;
  }

  /** Build the UI state: orphans plus candidates grouped per source. */
  state(): SessionState {
    const bySource = new Map<string, CandidateView[]>();
    for (const candidate of this.candidates()) {
      const list = bySource.get(candidate.source) ?? [];
      list.push({ candidate, accepted: false, skipped: false });
      bySource.set(candidate.source, list);
    }
    return {
      orphans: this.index.orphans,
      bySource,
      sources: [...bySource.keys()].sort(),
      appliedCount: this.appliedCount,
    };
  }

  /**
   * Preview the diff for applying one candidate (dry run). Returns the diff
   * lines of the first patch, or an empty list when nothing would change.
   */
  async preview(candidate: Candidate, strategy?: ApplyStrategy): Promise<string[]> {
    const result = await applyCandidates(
      this.adapter,
      [{ source: candidate.source, target: candidate.target, strategy: strategy ?? candidate.strategy }],
      { dryRun: true, frontmatterField: this.config.frontmatterField },
    );
    return result.patches[0]?.diff ?? [];
  }

  /**
   * Apply one candidate for real: writes through the adapter, records the
   * undo entry, and re-indexes so the orphan list and candidates refresh.
   */
  async apply(candidate: Candidate, strategy?: ApplyStrategy): Promise<void> {
    const result = await applyCandidates(
      this.adapter,
      [{ source: candidate.source, target: candidate.target, strategy: strategy ?? candidate.strategy }],
      { dryRun: false, frontmatterField: this.config.frontmatterField },
    );
    this.journal.record(result.undo);
    this.appliedCount += 1;
    await this.reindex();
  }

  /** Undo the most recent applied link and re-index. */
  async undo(): Promise<string[]> {
    const restored = await this.journal.undo(this.adapter, 1);
    await this.reindex();
    return restored;
  }

  /** Re-run the core index against the adapter (after writes). */
  async reindex(): Promise<void> {
    this.index = await indexVault(this.adapter, {
      rules: this.config.orphan,
      isIgnored: makeIgnorePredicate(this.config.ignore),
    });
  }
}