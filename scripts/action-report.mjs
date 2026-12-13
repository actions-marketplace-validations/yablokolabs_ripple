#!/usr/bin/env node
// Build a Markdown change-impact report from `ripple brief` JSON.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  args[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
}

const cli = args.cli;
const db = args.db;
const reportPath = args.report ?? "ripple-report.md";
const jsonPath = args.json ?? "ripple-report.json";

const changed = readFileSync(0, "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean);

const briefs = [];
const skipped = [];
for (const file of changed) {
  try {
    const out = execFileSync(process.execPath, [cli, "brief", file, "--db", db], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    briefs.push(JSON.parse(out));
  } catch {
    skipped.push(file);
  }
}

const hints = new Map();
const tests = new Set();
for (const brief of briefs) {
  for (const item of brief.also_change ?? []) {
    const current = hints.get(item.path) ?? { path: item.path, score: 0, commits: 0, seeds: new Set() };
    current.score = Math.max(current.score, item.score ?? 0);
    current.commits = Math.max(current.commits, item.commits ?? 0);
    current.seeds.add(brief.seeds?.[0] ?? "?");
    hints.set(item.path, current);
  }
  for (const test of brief.tests_to_run ?? []) tests.add(test);
}

const ranked = [...hints.values()].sort((a, b) => b.score - a.score);
const lines = [];

if (changed.length === 0) {
  lines.push("No changed files to brief.");
} else if (briefs.length === 0) {
  lines.push("None of the changed files are in the history graph yet.");
} else {
  lines.push(
    `**${changed.length} changed file${changed.length === 1 ? "" : "s"} briefed. ` +
      `${ranked.length} coupling hint${ranked.length === 1 ? "" : "s"} from git history.**`,
  );
  lines.push("");

  if (ranked.length > 0) {
    lines.push("### Most coupled with this change");
    lines.push("");
    lines.push("| File | Score | Commits | Seen from |");
    lines.push("|---|---:|---:|---|");
    for (const hint of ranked.slice(0, 10)) {
      const seeds = [...hint.seeds].map((s) => `\`${s}\``).join(", ");
      lines.push(`| \`${hint.path}\` | ${hint.score.toFixed(2)} | ${hint.commits} | ${seeds} |`);
    }
    lines.push("");
  }

  if (tests.size > 0) {
    lines.push("### Tests to run");
    lines.push("");
    for (const test of [...tests].sort()) lines.push(`- \`${test}\``);
    lines.push("");
  }

  lines.push("### Per-file briefs");
  lines.push("");
  for (const brief of briefs) {
    const seed = brief.seeds?.[0] ?? "?";
    lines.push(`<details><summary><code>${seed}</code></summary>`);
    lines.push("");
    const also = (brief.also_change ?? []).slice(0, 6);
    if (also.length > 0) {
      lines.push("Also changes with:");
      lines.push("");
      for (const item of also) {
        lines.push(
          `- \`${item.path}\` — ${item.score.toFixed(2)} across ${item.commits} commit${item.commits === 1 ? "" : "s"}`,
        );
      }
      lines.push("");
    } else {
      lines.push("No coupled files found.");
      lines.push("");
    }
    const fragility = brief.fragility?.[seed];
    if (fragility && fragility.repair_rate > 0) {
      lines.push(
        `Caution: ${Math.round(fragility.repair_rate * 100)}% of its ` +
          `${fragility.commits} changes were followed by a bug fix.`,
      );
      lines.push("");
    }
    const owners = brief.owners ?? [];
    if (owners.length > 0) {
      lines.push(`Owners: ${owners.map((o) => `${o.author} (${o.commits})`).join(", ")}`);
      lines.push("");
    }
    lines.push("</details>");
    lines.push("");
  }

  if (skipped.length > 0) {
    lines.push(`_Not in the graph (new or renamed): ${skipped.map((s) => `\`${s}\``).join(", ")}_`);
    lines.push("");
  }
}

writeFileSync(reportPath, lines.join("\n"));
writeFileSync(
  jsonPath,
  JSON.stringify(
    {
      changed,
      briefed: briefs.map((b) => b.seeds?.[0]).filter(Boolean),
      skipped,
      hints: ranked.map((h) => ({ path: h.path, score: h.score, commits: h.commits })),
      tests: [...tests].sort(),
    },
    null,
    2,
  ),
);
