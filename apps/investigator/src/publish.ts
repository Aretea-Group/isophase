import {
  ALERT_COMMENT_MAX_CHARS,
  alertDayOf,
  assessmentOf,
  bandOf,
  checkCounts,
  INCIDENT_COMMENT_MAX_CHARS,
  lookedAtWindows,
  stripCitations,
} from "@soc/contracts";
import { markedBody, type FindingsPublisher } from "@soc/sentinel-client";
import type { z } from "zod";

import type { InvestigationResult, InvestigationSummaryRecord } from "./contracts/run.ts";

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
 * What the result holds beside its summary, for the full form's Looked at line (PRD-15 §12 A3).
 *
 * Counters, cited query text and the alert's time — never a result row (AGENTS.md §10). Optional
 * throughout: a caller with the summary alone renders every other part unchanged.
 */
export type CommentFacts = Partial<
  Pick<InvestigationResult, "alert" | "queryOutcomes" | "citedQueries" | "citations">
>;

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
  /**
   * Every entity the agent named, in the Case order: compromised, then attacker-controlled, then
   * the rest (D3). The brief form keeps only the compromised ones, as the Compromised line.
   */
  entities: { value: string; state: string }[];
  /** The `compromised` entities' values only. Never the alert's own `compromisedEntity` (D12). */
  compromised: string[];
  /**
   * Looked at's lines, from the result (D17's untraced rules, §12 A3): the cited queries' windows
   * led by `cited only: `, then the check counts. Full form only.
   */
  lookedAt: string[];
  /** The leading side's reason; at 41–59, `Malicious: …` and `Benign: …`. Never dropped. */
  why: string[];
  /** The other side's reason. Absent at 41–59, where both sides are the Why. */
  against: string | undefined;
  /** Each `wouldFlip` item: `<expect> (not seen)` or `<expect> (not checked)` (D12). */
  wouldFlip: string[];
  /** `Still open (<who>): <ask>`, the one fact still unknown and who can answer it. */
  openQuestion: string | undefined;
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
  /** The Compromised line, label and "+k more" included. */
  compromised: 120,
  /** Each value on the Compromised line, shortened in the middle. */
  compromisedValue: 48,
  firstFound: 280,
  closing: 70,
} as const;

/** The Case tab's entity order (D3): compromised, then attacker-controlled, then the rest. */
const STATE_ORDER: Record<string, number> = { compromised: 0, "attacker-controlled": 1 };

/**
 * The comment's parts, from the summary and — for Looked at — the result around it (PRD-15 D12).
 *
 * The call is the D9 label in words. **No percentage and no impact** (D6): both stay in the run
 * record and in `evaluate`, and neither reaches the comment. Citation tokens are stripped and every
 * URL is defanged before anything is capped, so a cap can never cut a defanged URL back into a live
 * one.
 */
export function commentParts(record: SummaryRecord, facts: CommentFacts = {}): CommentParts {
  const summary = defangSummary(record);
  const assessment = assessmentOf(summary.tpPercent, summary.benignBasis);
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
  const entities = (summary.entities ?? [])
    .map((entity) => ({ value: flat(entity.value), state: entity.state.trim().toLowerCase() }))
    .filter((entity) => entity.value !== "")
    // Stable, so each state keeps the agent's own order.
    .toSorted((a, b) => (STATE_ORDER[a.state] ?? 2) - (STATE_ORDER[b.state] ?? 2));
  const ask = flat(summary.openQuestion?.ask ?? "");
  const who = flat(summary.openQuestion?.who ?? "");
  return {
    call: `Agent's assessment: ${assessment.label.toLowerCase()}`,
    entities,
    compromised: entities
      .filter((entity) => entity.state === "compromised")
      .map((entity) => entity.value),
    lookedAt: lookedAtLines(facts),
    why: reasons.why,
    against: reasons.against,
    wouldFlip: (summary.wouldFlip ?? [])
      .map((item) => ({ expect: flat(item.expect), status: flat(item.status) }))
      .filter((item) => item.expect !== "")
      .map((item) => `${item.expect} (${item.status.replaceAll("-", " ")})`),
    openQuestion:
      ask === "" ? undefined : who === "" ? `Still open: ${ask}` : `Still open (${who}): ${ask}`,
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
 * every Case section, in the Case order, with `- ` item lines for Entities, Looked at, Would flip,
 * Found and Did. Looked at is built from `facts`, the result's counters and cited queries.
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
export function renderFindings(record: SummaryRecord, facts: CommentFacts = {}): string {
  const parts = commentParts(record, facts);
  const paragraphs = [
    parts.call,
    ...list(
      "Entities:",
      parts.entities.map((entity) => `${entity.value} (${stateWord(entity.state)})`),
    ),
    ...list("Looked at:", parts.lookedAt),
    ...parts.why,
    ...(parts.against === undefined ? [] : [parts.against]),
    ...list("Would flip:", parts.wouldFlip),
    ...(parts.openQuestion === undefined ? [] : [parts.openQuestion]),
    ...list("Found:", parts.found),
    ...list("Did:", parts.did),
    ...(parts.whatHappened === undefined ? [] : [parts.whatHappened]),
    parts.closing,
  ];
  return paragraphs.join("\n\n");
}

/** A labelled list as one paragraph of `- ` item lines, or nothing when it is empty. */
function list(label: string, items: readonly string[]): string[] {
  return items.length === 0 ? [] : [[label, ...items.map((item) => `- ${item}`)].join("\n")];
}

/** The Case tab's word for a state: `targeted-only` reads `targeted` (D3). */
function stateWord(state: string): string {
  return state === "targeted-only" ? "targeted" : state;
}

/**
 * Looked at from what the result holds — no trace reaches the comment (PRD-15 D17, §12 A3).
 *
 * Line 1 is the windows of the cited queries, by the shared window formatter, led by `cited only: `
 * because the result keeps only the cited calls. Line 2 is the artifact's own `queryOutcomes`.
 * Either is omitted when its source is absent.
 */
function lookedAtLines(facts: CommentFacts): string[] {
  const alertDay = alertDayOf(facts.alert?.startTimeUtc, facts.alert?.timeGenerated);
  const cited = (facts.citedQueries ?? []).flatMap((entry) =>
    entry.id.startsWith("q") && entry.kql !== undefined
      ? [{ kql: entry.kql, ...(entry.outcome === undefined ? {} : { outcome: entry.outcome }) }]
      : [],
  );
  const windows = lookedAtWindows(cited, alertDay);
  const counts = checkCounts(facts.queryOutcomes ?? {});
  return [
    ...(windows.length === 0 ? [] : [`cited only: ${windows.join(", ")}`]),
    ...(counts === undefined ? [] : [counts]),
  ];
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
  facts: CommentFacts = {},
): string {
  const limit = maxChars ?? ALERT_COMMENT_MAX_CHARS;
  if (limit > INCIDENT_COMMENT_MAX_CHARS) {
    const full = markedBody(alertId, renderFindings(summary, facts));
    if (full.length <= limit) return full;
  }

  // Re-render short rather than cut the long one. A truncated body loses its tail, and the tail is
  // where the evidence and the disclaimer live — an analyst would be left with the confident
  // opening and none of the qualification.
  const overhead = markedBody(alertId, "").length;
  const brief = markedBody(alertId, renderBrief(summary, limit - overhead));
  if (brief.length <= limit) return brief;

  // Only a destination far smaller than any measured one reaches here: the never-dropped parts at
  // their caps total about 880 characters before the marker.
  return capText(brief, limit);
}

/**
 * The finding within a character budget — the brief form, for Defender's 1,000 (PRD-15 D12).
 *
 * The Case order, as paragraphs separated by blank lines and nothing else: Found items are
 * paragraphs of their own, never `- ` lines. The call, the Compromised line, the Why, the first
 * Found item and the closing are never dropped, each capped (`BRIEF_CAPS`); everything else is kept
 * whole or dropped whole, from the bottom up in D12's order — the narrative, then Did, then the
 * Found items after the first (last first), then Against, then Would flip, then the open question —
 * until the body fits `budget`. A capped part ends at a sentence boundary, or at a word boundary
 * followed by "…" — never mid-word. There is no Looked at line: the 1,000 characters go to the call
 * and its reasons (§4.3).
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
  const against = 2 + restFound.length;
  const slots: { text: string; drop?: number }[] = [
    { text: capText(parts.call, BRIEF_CAPS.call) },
    ...(parts.compromised.length === 0 ? [] : [{ text: compromisedLine(parts.compromised) }]),
    ...why.map((text) => ({ text })),
    ...(parts.against === undefined ? [] : [{ text: parts.against, drop: against }]),
    ...(parts.wouldFlip.length === 0
      ? []
      : [{ text: `Would flip: ${parts.wouldFlip.join("; ")}`, drop: against + 1 }]),
    ...(parts.openQuestion === undefined ? [] : [{ text: parts.openQuestion, drop: against + 2 }]),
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
 * `Compromised: <v1> · <v2> · +k more`, at most 120 characters (PRD-15 D12).
 *
 * Each value is shortened in the middle to 48 characters first: an entity value may be 128
 * characters with no word boundary, so the sentence-or-word cap alone would leave `Compromised: …`.
 * Values are kept in order while the line, its "+k more" included, still fits.
 */
export function compromisedLine(values: readonly string[]): string {
  const label = "Compromised: ";
  const shown = values.map((value) => middleElide(value, BRIEF_CAPS.compromisedValue));
  for (let count = shown.length; count > 0; count -= 1) {
    const more = shown.length - count;
    const line = `${label}${[...shown.slice(0, count), ...(more > 0 ? [`+${more} more`] : [])].join(" · ")}`;
    if (line.length <= BRIEF_CAPS.compromised) return line;
  }
  return `${label}+${shown.length} more`;
}

/** Shorten in the middle, so both ends of a UPN or host stay readable — as the Case tab does. */
export function middleElide(value: string, width: number): string {
  if (value.length <= width) return value;
  const head = Math.floor(((width - 1) * 3) / 5);
  return `${value.slice(0, head)}…${value.slice(value.length - (width - 1 - head))}`;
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
    ...(summary.wouldFlip === undefined
      ? {}
      : { wouldFlip: summary.wouldFlip.map((item) => ({ ...item, expect: clean(item.expect) })) }),
    ...(summary.openQuestion === undefined
      ? {}
      : {
          openQuestion: {
            ask: clean(summary.openQuestion.ask),
            who: clean(summary.openQuestion.who),
          },
        }),
    ...(summary.entities === undefined
      ? {}
      : {
          entities: summary.entities.map((entity) => ({ ...entity, value: clean(entity.value) })),
        }),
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
