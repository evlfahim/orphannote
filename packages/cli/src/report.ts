/**
 * JSON report writer for OrphanNote CLI.
 *
 * Every command that produces a report writes it as JSON to
 * `<vault>/.orphanote/report.json` (or a custom path via --report), and
 * prints the same JSON to stdout when --json is passed so the CLI composes
 * with other tools.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export interface ReportMeta {
  command: string;
  vault: string;
  generatedAt: string;
}

/** Write `report` as pretty JSON under `<vault>/.orphanote/`. */
export async function writeReport(vaultRoot: string, report: unknown, customPath?: string): Promise<string> {
  const target = customPath ?? path.join(vaultRoot, ".orphanote", "report.json");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(report, null, 2) + "\n", "utf8");
  return target;
}

/** Print a report to stdout (used with --json). */
export function printJson(report: unknown): void {
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

/** Build the standard report envelope. */
export function envelope(command: string, vault: string, data: Record<string, unknown>): ReportMeta & Record<string, unknown> {
  return {
    command,
    vault: path.resolve(vault),
    generatedAt: new Date().toISOString(),
    ...data,
  };
}