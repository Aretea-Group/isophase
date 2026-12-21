import {
  ALERT_COMMENT_MAX_CHARS,
  assessmentOf,
  bandOf,
  INCIDENT_COMMENT_MAX_CHARS,
  stripCitations,
} from "@soc/contracts";
import { markedBody, type FindingsPublisher } from "@soc/sentinel-client";
import type { z } from "zod";

import type { InvestigationSummaryRecord } from "./contracts/run.ts";

/**
 * What gets published is what the artifact recorded, not what the tool accepted.
 *
 * `InvestigationSummaryRecord` is the persisted, deliberately looser shape — `impact` and
 * `researchDone` are optional on it so artifacts written before those fields keep parsing. Taking
 * the strict TypeBox `InvestigationSummary` instead would mean the comment and the artifact could
 * describe the same run differently, and would make this unable to publish an older result at all.
 */
type SummaryRecord = z.infer<typeof InvestigationSummaryRecord>;

/**
 * The parts of the comment, in the Case tab's order (PRD-15 D12).
 *
 * One builder for both forms, so the full and the brief comment cannot put the same run's parts in
 * a different order or under different words. Each part is one line of text, labelled; the forms
 * differ only in how they lay the list items out and in what the brief one caps and drops.
 */
export interface CommentParts {
  /** `Agent's assessment: <D9 label, lower case>`. Never dropped. */
  call: string;
  /** The leading side's reason; at 41–59, `Malicious: …` and `Benign: …`. Never dropped. */
  why: string[];
  /** The other side's reason. Absent at 41–59, where both sides are the Why. */
  against: string | undefined;
  /** Each evidence item. The first is never dropped. */
  found: string[];
  /** Each line of enquiry. */
  did: string[];
  /** The narrative, kept whole or dropped whole — never clipped mid-sentence. */
  whatHappened: string | undefined;
  /** The disclaimer. Never dropped. */
  closing: string;
}

/**
 * The closing line, at most 70 characters (D12).
 *
 * It keeps the disclaimer that stops a reader assuming the case was actioned, and it makes no claim
 * about queries: the brief form used to say "the queries behind them are in the run artifact",
 * which was false for every run without a trace.
 */
export const COMMENT_CLOSING =
  "Automated agent; this alert's status and classification are unchanged.";

/** The D12 caps for the brief form's never-dropped parts, label included. */
export const BRIEF_CAPS = {
  call: 110,
  why: 300,
  /** Each side at 41–59; the two together are the Why. */
  whySide: 140,
  firstFound: 280,
  closing: 70,
} as const;

/**
 * The comment's parts, from the fields today's summaries carry (PRD-15 Phase 1).
 *
 * The call is the D9 label in words. **No percentage and no impact** (D6): both stay in the run
 * record and in `evaluate`, and neither reaches the comment. Citation tokens are stripped and every
 * URL is defanged before anything is capped, so a cap can never cut a defanged URL back into a live
 * one.
 */
export function commentParts(record: SummaryRecord): CommentParts {
  const summary = defangSummary(record);
  const assessment = assessmentOf(summary.tpPercent);
  const tp = flat(summary.tpReason);
  const fp = flat(summary.fpReason);
  const leaning = bandOf(summary.tpPercent);
  const reasons =
    leaning === "inconclusive"
      ? { why: [`Malicious: ${tp}`, `Benign: ${fp}`], against: undefined }
      : leaning === "true-positive"
        ? { why: [`Why: ${tp}`], against: `Against: ${fp}` }
        : { why: [`Why: ${fp}`], against: `Against: ${tp}` };
  const happened = flat(summary.whatHappened);
  return {
    call: `Agent's assessment: ${assessment.label.toLowerCase()}`,
    why: reasons.why,
    against: reasons.against,
    found: summary.keyEvidence.map(flat).filter((item) => item !== ""),
    did: (summary.researchDone ?? []).map(flat).filter((item) => item !== ""),
    whatHappened: happened === "" ? undefined : `What happened: ${happened}`,
    closing: COMMENT_CLOSING,
  };
}

/**
 * The finding, as an analyst reads it on their own case — the full form (PRD-15 D12, §4.3).
 *
 * For a destination that takes a long comment (Sentinel documents 30,000 characters on an alert):
 * every Case section, in the Case order, with `- ` item lines for Found and Did.
 *
 * Rendering lives here rather than in `@soc/sentinel-client` because it is a judgement about how
 * this project's assessment should read, not a property of any connector — and because the summary
 * type is the investigator's, which that package deliberately does not know about (ADR 013 §2).
 *
 * It states the **agent's assessment in words** — "Agent's assessment: false positive" — and the
 * reasoning behind it, which amends ADR 013 §2's likelihood (ADR 018). It still writes **no
 * classification, no status, no determination and no recommended action**: those are Defender's
 * and Sentinel's own fields, PRD-10 §3 fences them out permanently, and this function is where the
 * temptation actually lands. The comment is text on the case, never a state change.
 */
export function renderFindings(record: SummaryRecord): string {
  const parts = commentParts(record);
  const paragraphs = [
    parts.call,
    ...parts.why,
    ...(parts.against === undefined ? [] : [parts.against]),
    ...(parts.found.length === 0 ? [] : [["Found:", ...parts.found.map(listItem)].join("\n")]),
    ...(parts.did.length === 0 ? [] : [["Did:", ...parts.did.map(listItem)].join("\n")]),
    ...(parts.whatHappened === undefined ? [] : [parts.whatHappened]),
    parts.closing,
  ];
  return paragraphs.join("\n\n");
}

function listItem(text: string): string {
  return `- ${text}`;
}

/**
 * Which publisher a run should use (PRD-10 §4.1 D1, ADR 013 §7).
 *
 * A **capability** check, not a kind check: the question is "does this source know how to publish
 * findings", which every source answers for itself. `AGENTS.md` §3 forbids branching investigation
 * control flow on source *kind* — `if (kind === "defender")` — and this is the shape that avoids it
 * while still letting one source do something another cannot.
 *
 * **Opt-in, and the default is off.** Writing to someone's live case should not follow from
 * selecting a connector: `docs/defender-setup.md` describes the read-only permission pair as a
 * complete configuration, and a run that began commenting on a tenant because `SECURITY_SOURCES`
 * changed would make a liar of it. The permission is a second gate — without it the write fails and
 * is recorded rather than lost — but a gate you pass through twice is the right number here.
 */
export function selectPublisher(
  primaryClient: unknown,
  options: { enabled: boolean },
): FindingsPublisher | undefined {
  if (!options.enabled) return undefined;
  const candidate = primaryClient as Partial<FindingsPublisher> | undefined;
  if (typeof candidate?.publishFindings !== "function" || typeof candidate.id !== "string") {
    return undefined;
  }
  return candidate as FindingsPublisher;
}

/**
 * The body as it reaches the case, marker included and shaped to what the destination accepts.
 *
 * `maxChars` comes from the publisher, because the limit is a property of the destination and not of
 * this project: Graph takes 1,000 characters on an incident comment, Sentinel documents 30,000 on an
 * alert. Defaulting to the larger one preserves the local publisher's behaviour, which has no limit
 * at all.
 *
 * A destination at or under the incident limit always gets the brief form, even when the full one
 * would fit: Defender is not known to keep `- ` item lines (PRD-15 D12, F2), and the brief form uses
 * only the blank-line paragraphs it already publishes.
 */
export function findingsComment(
  alertId: string,
  summary: SummaryRecord,
  maxChars?: number,
): string {
  const limit = maxChars ?? ALERT_COMMENT_MAX_CHARS;
  if (limit > INCIDENT_COMMENT_MAX_CHARS) {
    const full = markedBody(alertId, renderFindings(summary));
    if (full.length <= limit) return full;
  }

  // Re-render short rather than cut the long one. A truncated body loses its tail, and the tail is
  // where the evidence and the disclaimer live — an analyst would be left with the confident
  // opening and none of the qualification.
  const overhead = markedBody(alertId, "").length;
  const brief = markedBody(alertId, renderBrief(summary, limit - overhead));
  if (brief.length <= limit) return brief;

  // Only a destination far smaller than any measured one reaches here: the never-dropped parts at
  // their caps total about 760 characters before the marker.
  return capText(brief, limit);
}

/**
 * The finding within a character budget — the brief form, for Defender's 1,000 (PRD-15 D12).
 *
 * The Case order, as paragraphs separated by blank lines and nothing else: Found items are
 * paragraphs of their own, never `- ` lines. The call, the Why, the first Found item and the closing
 * are never dropped, each capped (`BRIEF_CAPS`); everything else is kept whole or dropped whole,
 * from the bottom up in D12's order — the narrative, then Did, then the Found items after the first
 * (last first), then Against — until the body fits `budget`. A capped part ends at a sentence
 * boundary, or at a word boundary followed by "…" — never mid-word.
 *
 * `budget` is what the body may take once the marker is added; the default is the incident limit,
 * for a caller that renders the body alone.
 */
export function renderBrief(
  record: SummaryRecord,
  budget: number = INCIDENT_COMMENT_MAX_CHARS,
): string {
  const parts = commentParts(record);
  const why =
    parts.why.length === 1
      ? parts.why.map((reason) => capText(reason, BRIEF_CAPS.why))
      : parts.why.map((side) => capText(side, BRIEF_CAPS.whySide));
  const [firstFound, ...restFound] = parts.found;

  // The Case order. `drop` is the D12 drop order, lowest first; a part without one is never dropped.
  const slots: { text: string; drop?: number }[] = [
    { text: capText(parts.call, BRIEF_CAPS.call) },
    ...why.map((text) => ({ text })),
    ...(parts.against === undefined ? [] : [{ text: parts.against, drop: 2 + restFound.length }]),
    ...(firstFound === undefined
      ? []
      : [{ text: capText(`Found: ${firstFound}`, BRIEF_CAPS.firstFound) }]),
    // The later Found items go last first: item 3 before item 2.
    ...restFound.map((evidence, index) => ({
      text: `Found: ${evidence}`,
      drop: 2 + restFound.length - 1 - index,
    })),
    ...(parts.did.length === 0 ? [] : [{ text: `Did: ${parts.did.join("; ")}`, drop: 1 }]),
    ...(parts.whatHappened === undefined ? [] : [{ text: parts.whatHappened, drop: 0 }]),
    { text: capText(parts.closing, BRIEF_CAPS.closing) },
  ];

  let kept = slots;
  const render = (): string => kept.map((slot) => slot.text).join("\n\n");
  for (let rank = 0; render().length > budget; rank += 1) {
    if (!kept.some((slot) => slot.drop !== undefined)) break;
    kept = kept.filter((slot) => slot.drop !== rank);
  }
  return render();
}

/**
 * `text` in at most `cap` characters, cut where a reader can tell it was cut (PRD-15 D12).
 *
 * At a sentence boundary when one keeps at least half the cap; otherwise at a word boundary, with
 * "…". Never mid-word, so a capped part never reads as a complete statement it was not. The half-cap
 * floor stops a short first sentence from throwing away most of the room.
 */
export function capText(text: string, cap: number): string {
  if (text.length <= cap) return text;
  let sentenceEnd = -1;
  for (const match of text.matchAll(/[.!?]["')\]\u201d\u2019]*(?=\s)/g)) {
    const end = match.index + match[0].length;
    if (end > cap) break;
    sentenceEnd = end;
  }
  if (sentenceEnd >= cap / 2) return text.slice(0, sentenceEnd);

  const ellipsis = "…";
  const room = text.slice(0, cap - ellipsis.length + 1);
  const space = room.lastIndexOf(" ");
  if (space <= 0) return `${text.slice(0, cap - ellipsis.length)}${ellipsis}`;
  return `${text.slice(0, space).replace(/[\s,;:\u2013\u2014-]+$/, "")}${ellipsis}`;
}

/**
 * Every published field with its citation tokens stripped and its URLs made non-clickable (PRD-12
 * §4.1 D6, PRD-15 D12).
 *
 * A comment steered by a hostile page is sticky — the marker makes a re-run report
 * `alreadyPresent` rather than replace it — so it should at least not hand the analyst a live link.
 * Done before `renderBrief` caps, so a cap cannot cut a defanged URL back into a live one. The
 * citation tokens (`[q3]`) are links in the console and noise on a case, which has no step to link
 * to. The run artifact keeps the summary as submitted; only the comment is rewritten.
 */
function defangSummary(summary: SummaryRecord): SummaryRecord {
  return {
    ...summary,
    tpReason: clean(summary.tpReason),
    fpReason: clean(summary.fpReason),
    whatHappened: clean(summary.whatHappened),
    keyEvidence: summary.keyEvidence.map(clean),
    ...(summary.researchDone === undefined
      ? {}
      : { researchDone: summary.researchDone.map(clean) }),
  };
}

function clean(text: string): string {
  return defangUrls(stripCitations(text));
}

/**
 * `https://evil.example/p` → `hxxps://evil[.]example/p`, in any letter case.
 *
 * Works on the whole URL token, from the first scheme to the next whitespace, so a scheme nested
 * inside it (`https://https://evil.example`, `https://a@http://evil.example`) is defanged too, as
 * are dots anywhere in the token. No word boundary before the scheme, so `see_https://…` is caught,
 * and any run of slashes or backslashes after the colon, which browsers normalise.
 */
export function defangUrls(text: string): string {
  return text.replaceAll(/h(?:tt)ps?:[/\\]+\S*/gi, (token) =>
    token
      .replaceAll(
        /(h)(tt)(ps?):/gi,
        (_match, h: string, tt: string, scheme: string) =>
          `${h}${tt.replaceAll(/t/gi, (t) => (t === "T" ? "X" : "x"))}${scheme}:`,
      )
      .replaceAll(".", "[.]"),
  );
}

/** One line: a part is a paragraph, so a newline inside a field must not start another. */
function flat(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
