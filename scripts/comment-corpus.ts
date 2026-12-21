/**
 * PRD-15 AC8 — every completed summary in the local corpus, rendered for a Defender incident.
 *
 *   bun scripts/comment-corpus.ts [--root <dir>]...   (default: .data)
 *
 * Walks the roots for run artifacts (`*.json` with `results[].summary`; anything that does not parse
 * is skipped and counted), renders each completed summary as `findingsComment` would for Graph's
 * 1,000-character incident limit, and checks every AC8 bullet against it. Prints the count and the
 * number of failures, and exits non-zero on any failure.
 *
 * The corpus is local measurement data and never committed (ADR 012); this prints rule names, file
 * paths and alert ids, never a body.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import type { z } from "zod";

import { InvestigationSummaryRecord } from "../apps/investigator/src/contracts/run.ts";
import {
  BRIEF_CAPS,
  compromisedLine,
  defangUrls,
  findingsComment,
} from "../apps/investigator/src/publish.ts";
import { INCIDENT_COMMENT_MAX_CHARS } from "../packages/contracts/src/analyst.ts";
import { assessmentOf, bandOf } from "../packages/contracts/src/assessment.ts";
import { CITATION_GROUP, stripCitations } from "../packages/contracts/src/citations.ts";
import { findingsMarker } from "../packages/sentinel-client/src/publisher.ts";

type Summary = z.infer<typeof InvestigationSummaryRecord>;

/** The words PRD-10 §3 and PRD-15 D12 keep out of the comment, as the publish test spells them. */
export const FORBIDDEN = [
  "TruePositive",
  "BenignPositive",
  "determination",
  "Recommended action",
  "Not malicious",
];
const DISCLAIMER = "status and classification are unchanged";
const IMPACTS = [undefined, "none", "contained", "confirmed-compromise", "unknown"] as const;
const BAND_POINTS = {
  "true-positive": [60, 75, 100],
  inconclusive: [41, 50, 59],
  "false-positive": [0, 20, 40],
} as const;
/** Larger files are pools and telemetry, not run artifacts; a run artifact is kilobytes. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

function text(value: string): string {
  return defangUrls(stripCitations(value)).replace(/\s+/g, " ").trim();
}

/**
 * Whether `paragraph` is `source` whole, or `source` cut cleanly: at a sentence boundary, or at a
 * word boundary followed by "…". Anything else is a mid-sentence or mid-word clip.
 */
export function cleanCutOf(paragraph: string, source: string): boolean {
  if (paragraph === source) return true;
  if (paragraph.endsWith("…")) {
    const kept = paragraph.slice(0, -1);
    if (kept === "" || !source.startsWith(kept)) return false;
    return /[\s,;:–—-]/.test(source.charAt(kept.length)) && !/\s$/.test(kept);
  }
  return (
    /[.!?]["')\]”’]*$/.test(paragraph) &&
    source.startsWith(paragraph) &&
    /\s/.test(source.charAt(paragraph.length))
  );
}

/**
 * The words the renderer wrote itself (PRD-15 §12 A2): the marker, the call line, the closing line
 * and each paragraph's label. The agent's own sentences, which the comment quotes, are left out —
 * the forbidden-word fence is about the comment never stating a classification, and quoting the
 * agent's "…has no threat name, determination, or remediation result" does not.
 */
export function rendererText(body: string): string {
  const paragraphs = body.split("\n\n");
  const middle = paragraphs
    .slice(2, -1)
    .map((paragraph) => /^[A-Z][A-Za-z ]*(?: \([\w-]+\))?: /.exec(paragraph)?.[0] ?? "");
  return [paragraphs[0] ?? "", paragraphs[1] ?? "", ...middle, paragraphs.at(-1) ?? ""].join("\n");
}

/** Every AC8 rule `body` breaks, by name. Empty when it passes. */
export function checkSummary(alertId: string, summary: Summary): string[] {
  const failures: string[] = [];
  const fail = (rule: string) => failures.push(rule);
  const body = findingsComment(alertId, summary, INCIDENT_COMMENT_MAX_CHARS);
  const paragraphs = body.split("\n\n");

  // ≤1,000 characters.
  if (body.length > INCIDENT_COMMENT_MAX_CHARS) fail("over 1000 characters");

  // Only paragraphs separated by blank lines.
  if (/\n{3,}/.test(body) || paragraphs.some((p) => p.includes("\n") || p.trim() !== p)) {
    fail("not only blank-line paragraphs");
  }
  if (/^- /m.test(body)) fail("item line in the brief form");

  // The sources each paragraph may come from, uncapped.
  const band = bandOf(summary.tpPercent);
  const tp = text(summary.tpReason);
  const fp = text(summary.fpReason);
  const call = `Agent's assessment: ${assessmentOf(summary.tpPercent, summary.benignBasis).label.toLowerCase()}`;
  const why =
    band === "inconclusive"
      ? [`Malicious: ${tp}`, `Benign: ${fp}`]
      : [`Why: ${band === "true-positive" ? tp : fp}`];
  const against =
    band === "inconclusive" ? undefined : `Against: ${band === "true-positive" ? fp : tp}`;
  const found = summary.keyEvidence.map(text).filter((item) => item !== "");
  const did = (summary.researchDone ?? []).map(text).filter((item) => item !== "");
  const happened = text(summary.whatHappened);
  const compromised = (summary.entities ?? [])
    .filter((entity) => entity.state.trim().toLowerCase() === "compromised")
    .map((entity) => text(entity.value))
    .filter((value) => value !== "");
  const flips = (summary.wouldFlip ?? [])
    .filter((item) => text(item.expect) !== "")
    .map((item) => `${text(item.expect)} (${text(item.status).replaceAll("-", " ")})`);
  const ask = text(summary.openQuestion?.ask ?? "");
  const who = text(summary.openQuestion?.who ?? "");
  const sources = [
    call,
    ...(compromised.length === 0 ? [] : [compromisedLine(compromised)]),
    ...(flips.length === 0 ? [] : [`Would flip: ${flips.join("; ")}`]),
    ...(ask === "" ? [] : [who === "" ? `Still open: ${ask}` : `Still open (${who}): ${ask}`]),
    ...why,
    ...(against === undefined ? [] : [against]),
    ...found.map((item) => `Found: ${item}`),
    ...(did.length === 0 ? [] : [`Did: ${did.join("; ")}`]),
    ...(happened === "" ? [] : [`What happened: ${happened}`]),
  ];

  // The marker leads; the never-dropped parts follow in the Case order, each within its cap.
  const [marker, callLine, ...afterCall] = paragraphs;
  if (marker !== findingsMarker(alertId)) fail("marker not first");
  if (callLine !== call) fail("call line missing or wrong");
  if (call.length > BRIEF_CAPS.call) fail("call line over cap");
  // The Compromised line, when the summary has a compromised entity, sits between call and Why.
  const rest = compromised.length === 0 ? afterCall : afterCall.slice(1);
  if (compromised.length > 0) {
    const line = afterCall[0] ?? "";
    if (line !== compromisedLine(compromised)) fail("Compromised line missing or wrong");
    if (line.length > BRIEF_CAPS.compromised) fail("Compromised line over cap");
  }
  const whyLines = rest.slice(0, why.length);
  why.forEach((source, index) => {
    const line = whyLines[index];
    const cap = why.length === 1 ? BRIEF_CAPS.why : BRIEF_CAPS.whySide;
    if (line === undefined || !cleanCutOf(line, source)) fail("Why missing");
    else if (line.length > cap) fail("Why over cap");
  });
  if (whyLines.join("\n\n").length > BRIEF_CAPS.why) fail("Why over cap");
  const firstFound = found[0];
  if (firstFound !== undefined) {
    const line = rest.find((p) => p.startsWith("Found: "));
    if (line === undefined || !cleanCutOf(line, `Found: ${firstFound}`))
      fail("first Found missing");
    else if (line.length > BRIEF_CAPS.firstFound) fail("first Found over cap");
  }
  if (compromised.length === 0 && body.includes("\n\nCompromised: ")) {
    fail("Compromised line without a compromised entity");
  }
  const closing = paragraphs.at(-1) ?? "";
  if (!closing.includes(DISCLAIMER)) fail("disclaimer missing");
  if (closing.length > BRIEF_CAPS.closing) fail("closing over cap");

  // No part ends mid-sentence: every paragraph is a source, whole or cleanly cut.
  for (const paragraph of paragraphs.slice(1, -1)) {
    if (!sources.some((source) => cleanCutOf(paragraph, source))) fail("part cut mid-sentence");
  }

  // Byte-identical within the band and across impacts; no percentage, no impact.
  for (const tpPercent of BAND_POINTS[band]) {
    for (const impact of IMPACTS) {
      const variant: Summary = { ...summary, tpPercent, fpPercent: 100 - tpPercent };
      if (impact === undefined) delete variant.impact;
      else variant.impact = impact;
      if (findingsComment(alertId, variant, INCIDENT_COMMENT_MAX_CHARS) !== body) {
        fail("not byte-identical within band or across impact");
      }
    }
  }
  if (/% true positive/.test(body)) fail("percentage opener");
  if (/^Impact:/m.test(body)) fail("Impact line");

  // No citation token, no forbidden word, and no claim about queries.
  if (new RegExp(CITATION_GROUP.source).test(body)) fail("citation token");
  const own = rendererText(body);
  for (const word of FORBIDDEN) if (own.includes(word)) fail(`forbidden word "${word}"`);
  if (/quer/i.test(closing) || body.includes("in the run artifact")) fail("claim about queries");

  return [...new Set(failures)];
}

function* jsonFiles(dir: string): Generator<string> {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* jsonFiles(path);
    else if (entry.isSymbolicLink()) {
      const stat = statSync(path, { throwIfNoEntry: false });
      if (stat?.isDirectory()) yield* jsonFiles(path);
      else if (stat?.isFile() && entry.name.endsWith(".json")) yield path;
    } else if (entry.isFile() && entry.name.endsWith(".json")) yield path;
  }
}

function main(): number {
  const args = process.argv.slice(2);
  const roots: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--root" && args[index + 1] !== undefined) roots.push(args[++index] ?? "");
  }
  if (roots.length === 0) roots.push(".data");

  let files = 0;
  let skipped = 0;
  let rendered = 0;
  const distinct = new Set<string>();
  const failed: { path: string; alertId: string; rules: string[] }[] = [];
  const byRule = new Map<string, number>();

  for (const root of roots) {
    for (const path of jsonFiles(root)) {
      files += 1;
      if (statSync(path).size > MAX_FILE_BYTES) {
        skipped += 1;
        continue;
      }
      let run: unknown;
      try {
        run = JSON.parse(readFileSync(path, "utf8"));
      } catch {
        skipped += 1;
        continue;
      }
      const results = (run as { results?: unknown } | null)?.results;
      if (!Array.isArray(results)) continue;
      for (const result of results as Record<string, unknown>[]) {
        if (result === null || typeof result !== "object" || result["summary"] === undefined) {
          continue;
        }
        if (result["status"] !== undefined && result["status"] !== "completed") continue;
        const parsed = InvestigationSummaryRecord.safeParse(result["summary"]);
        if (!parsed.success) {
          skipped += 1;
          continue;
        }
        const alertId = typeof result["alertId"] === "string" ? result["alertId"] : "unknown";
        rendered += 1;
        distinct.add(JSON.stringify(parsed.data));
        const rules = checkSummary(alertId, parsed.data);
        if (rules.length > 0) {
          failed.push({ path, alertId, rules });
          for (const rule of rules) byRule.set(rule, (byRule.get(rule) ?? 0) + 1);
        }
      }
    }
  }

  console.log(`roots: ${roots.join(", ")}`);
  console.log(`files scanned: ${files} (skipped: ${skipped} unparsable or too large)`);
  console.log(`summaries rendered for a Defender incident (maxChars 1000): ${rendered}`);
  console.log(`distinct summaries: ${distinct.size}`);
  console.log(`failures: ${failed.length}`);
  for (const [rule, count] of [...byRule].toSorted((a, b) => b[1] - a[1])) {
    console.log(`  ${count}\t${rule}`);
  }
  for (const failure of failed.slice(0, 20)) {
    console.log(`  ${failure.path} ${failure.alertId}: ${failure.rules.join("; ")}`);
  }
  return failed.length === 0 && rendered > 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main());
