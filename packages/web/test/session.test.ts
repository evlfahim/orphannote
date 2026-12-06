/**
 * Tests for the web UI's pure session layer (in-memory vault adapter +
 * Session: index, candidates, diff preview, apply, undo). Runs in the node
 * environment — no DOM needed.
 */

import { describe, expect, it } from "vitest";
import { indexVault, loadConfig, suggest } from "@orphanote/core";
import { MemoryVaultAdapter } from "../src/vault.js";
import { Session, type CandidateView } from "../src/session.js";
import { DEMO_VAULT } from "../src/demo.js";

async function demoSession(): Promise<Session> {
  return Session.create(new MemoryVaultAdapter(DEMO_VAULT), loadConfig(null));
}

describe("MemoryVaultAdapter", () => {
  it("lists, reads, writes, and checks existence", async () => {
    const adapter = new MemoryVaultAdapter({ "a.md": "# A\n", "b.ts": "export const x = 1;\n" });
    expect(await adapter.listFiles()).toEqual(["a.md", "b.ts"]);
    expect(await adapter.readFile("a.md")).toBe("# A\n");
    await adapter.writeFile("a.md", "# A\n[[b]]\n");
    expect(await adapter.readFile("a.md")).toBe("# A\n[[b]]\n");
    expect(await adapter.exists("b.ts")).toBe(true);
    expect(await adapter.exists("nope.md")).toBe(false);
    await expect(adapter.readFile("nope.md")).rejects.toThrow(/not found/);
  });

  it("resolves targets by path, basename, title, and alias", async () => {
    const adapter = new MemoryVaultAdapter({
      "notes/alpha.md": "---\ntitle: Alpha\naliases: [The Alpha]\n---\n# Alpha\n",
    });
    expect(await adapter.resolvePath("notes/alpha.md")).toBe("notes/alpha.md");
    expect(await adapter.resolvePath("alpha")).toBe("notes/alpha.md");
    expect(await adapter.resolvePath("Alpha")).toBe("notes/alpha.md");
    expect(await adapter.resolvePath("the alpha")).toBe("notes/alpha.md");
    expect(await adapter.resolvePath("alpha#section")).toBe("notes/alpha.md");
    expect(await adapter.resolvePath("missing")).toBeNull();
  });

  it("rebuilds the name index after writes", async () => {
    const adapter = new MemoryVaultAdapter({});
    expect(await adapter.resolvePath("newcomer")).toBeNull();
    await adapter.writeFile("notes/newcomer.md", "# Newcomer\n");
    expect(await adapter.resolvePath("newcomer")).toBe("notes/newcomer.md");
  });
});

describe("Session", () => {
  it("indexes the demo vault and finds orphans", async () => {
    const session = await demoSession();
    const state = session.state();
    const paths = state.orphans.map((o) => o.path);
    expect(paths).toContain("notes/gamma.md");
    expect(paths).toContain("notes/zeta.md");
    // alpha has an outbound link but no inbound ones: flagged no-inbound.
    const alpha = state.orphans.find((o) => o.path === "notes/alpha.md");
    expect(alpha?.kinds).toContain("no-inbound");
    expect(alpha?.inbound).toBe(0);
    expect(state.sources.length).toBeGreaterThan(0);
  });

  it("ranks candidates with explainable reasons", async () => {
    const session = await demoSession();
    const candidates = session.candidates();
    expect(candidates.length).toBeGreaterThan(0);
    for (const c of candidates) {
      expect(c.score.total).toBeGreaterThanOrEqual(session.config.minScore);
      expect(c.score.total).toBeLessThanOrEqual(1);
      expect(["inline", "section", "frontmatter"]).toContain(c.strategy);
    }
    // gamma mentions parseChunk / src/chunk.ts: the code signal should fire.
    const gamma = candidates.filter((c) => c.source === "notes/gamma.md");
    expect(gamma.length).toBeGreaterThan(0);
    const codeReasons = gamma.flatMap((c) => c.score.reasons).join(" | ");
    expect(codeReasons.toLowerCase()).toContain("chunk");
  });

  it("produces a diff preview without writing (dry run)", async () => {
    const session = await demoSession();
    const candidate = session.candidates()[0]!;
    const before = await session.adapter.readFile(candidate.source);
    const diff = await session.preview(candidate);
    expect(diff.length).toBeGreaterThan(0);
    expect(diff.some((l) => l.startsWith("+"))).toBe(true);
    // Dry run must not touch the vault.
    expect(await session.adapter.readFile(candidate.source)).toBe(before);
  });

  it("applies a link, refreshes state, and records undo", async () => {
    const session = await demoSession();
    const candidate = session.candidates()[0]!;
    await session.apply(candidate);
    const after = await session.adapter.readFile(candidate.source);
    expect(after).toContain(candidate.target.split("/").pop()!.replace(/\.mdx?$/, ""));
    expect(session.state().appliedCount).toBe(1);

    const restored = await session.undo();
    expect(restored).toContain(candidate.source);
    const before = await session.adapter.readFile(candidate.source);
    expect(before).not.toContain(candidate.target.split("/").pop()!.replace(/\.mdx?$/, ""));
    expect(session.state().appliedCount).toBe(1); // counter stays; journal is empty
  });

  it("state() groups candidates per source with UI flags", async () => {
    const session = await demoSession();
    const state = session.state();
    const views: CandidateView[] = [...state.bySource.values()].flat();
    expect(views.length).toBeGreaterThan(0);
    for (const v of views) {
      expect(v.accepted).toBe(false);
      expect(v.skipped).toBe(false);
      expect(v.candidate.source).toBe(v.candidate.source);
    }
    // Every source with candidates is an orphan note.
    const orphanPaths = new Set(state.orphans.map((o) => o.path));
    for (const source of state.sources) {
      expect(orphanPaths.has(source)).toBe(true);
    }
  });

  it("works with the default demo vault when no adapter is given", async () => {
    const session = await Session.create();
    expect(session.index.notes.size).toBeGreaterThan(0);
    expect(session.candidates().length).toBeGreaterThan(0);
  });

  it("re-indexing after a manual write changes the graph", async () => {
    const session = await demoSession();
    const alphaInboundBefore = session.index.inbound.get("notes/alpha.md")?.length ?? 0;
    await session.adapter.writeFile("notes/zeta.md", "Now links to [[alpha]].\n");
    await session.reindex();
    const zeta = session.index.orphans.find((o) => o.path === "notes/zeta.md");
    expect(zeta?.outbound).toBe(1);
    // alpha gained an inbound link from zeta.
    expect(session.index.inbound.get("notes/alpha.md")?.length ?? 0).toBe(alphaInboundBefore + 1);
    // Sanity: the core engine agrees with the session's index.
    const fresh = await indexVault(session.adapter, { rules: session.config.orphan });
    expect(fresh.orphans.length).toBe(session.index.orphans.length);
    expect(suggest(fresh).length).toBe(session.candidates().length);
  });
});