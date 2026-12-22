/**
 * The verdict bands and the label an analyst reads (PRD-15 D9, D13).
 *
 * One definition, here, so the console, `evaluate` and the published comment cannot describe the
 * same run differently. The console's own 30–70 band disagreed with `evaluate`'s 41–59 until PRD-15;
 * that is the drift this module exists to make unrepresentable.
 */

/**
 * The verdict bands (PRD-6 §6.10).
 *
 * These **partition** `[0, 100]`: no percentage satisfies two classes. The previous bands overlapped
 * — a true positive passed at `>= 60` while an inconclusive passed across `30–70` — so a constant
 * `65` was simultaneously a passing true positive and a passing inconclusive.
 */
export const BANDS = {
  falsePositiveMax: 40,
  inconclusiveMin: 41,
  inconclusiveMax: 59,
  truePositiveMin: 60,
} as const;

export type Band = "true-positive" | "inconclusive" | "false-positive";

/** Which band a likelihood falls in. */
export function bandOf(tpPercent: number): Band {
  if (tpPercent >= BANDS.truePositiveMin) return "true-positive";
  if (tpPercent <= BANDS.falsePositiveMax) return "false-positive";
  return "inconclusive";
}

/**
 * What a low call rests on (PRD-15 D8).
 *
 * `nothing-found` is the case where the call rests only on finding nothing malicious, with no
 * positive benign evidence. Recorded so that case is not filed as a false positive.
 */
export const BENIGN_BASES = ["rule-misfire", "authorised-activity", "nothing-found"] as const;
export type BenignBasis = (typeof BENIGN_BASES)[number];

/**
 * Which way the call leans, for colour and for the comment's leading reason.
 *
 * `absence` is a benign call that rests only on finding nothing. It is kept apart from `benign`
 * because it must not borrow the benign colour: analysts shown a benign verdict missed planted
 * attacks far more often (arXiv 2511.13860), and a call that rests on absence is the weakest kind.
 */
export type Lean = "malicious" | "benign" | "absence" | "undetermined";

export interface Assessment {
  /** The words, e.g. "Benign positive — authorised activity". */
  label: string;
  /** The run list's short form. */
  short: "TP" | "?" | "BP" | "FP" | "NF";
  lean: Lean;
}

/**
 * The call, as words (PRD-15 D9). Display only: bands and scoring are unchanged.
 *
 * Neither a percentage nor `impact` is part of it — the window and the comment show the call and
 * the reasoning behind it, never a likelihood (D6). `benignBasis` is read only at or below the
 * false-positive bound; a run written before it existed has none and keeps "False positive".
 */
export function assessmentOf(tpPercent: number, benignBasis?: string): Assessment {
  switch (bandOf(tpPercent)) {
    case "true-positive":
      return { label: "True positive", short: "TP", lean: "malicious" };
    case "inconclusive":
      return { label: "Undetermined", short: "?", lean: "undetermined" };
    case "false-positive":
      break;
  }
  switch (benignBasis) {
    case "authorised-activity":
      return { label: "Benign positive — authorised activity", short: "BP", lean: "benign" };
    case "rule-misfire":
      return { label: "False positive — rule misfire", short: "FP", lean: "benign" };
    case "nothing-found":
      return { label: "Likely benign — nothing malicious found", short: "NF", lean: "absence" };
    default:
      return { label: "False positive", short: "FP", lean: "benign" };
  }
}

/**
 * The part an entity played in the alert's activity — what a first-line triage can read in the logs
 * (PRD-15 §12 A6).
 *
 * The labels were verdicts: `compromised`, `targeted-only`, `attacker-controlled`, `clean`. A triage
 * of a dozen queries does not establish compromise, and the label outran the call it sat under —
 * "COMPROMISED" in red on a run at 60%, and a Compromised line in the Defender comment where nobody
 * sees the percentage. A role says only what the logs show:
 *
 * - `affected` — the account, host or resource the activity happened on or acted as;
 * - `source` — where the activity came from: the address, domain, account or app behind it;
 * - `involved` — in the activity some other way, e.g. a resource it touched;
 * - `unknown` — named, but its part is not established.
 */
export const ENTITY_ROLES = ["affected", "source", "involved", "unknown"] as const;
export type EntityRole = (typeof ENTITY_ROLES)[number];

/** Read order: what was acted on, then where it came from, then the rest. */
export const ENTITY_ROLE_ORDER: Readonly<Record<EntityRole, number>> = {
  affected: 0,
  source: 1,
  involved: 2,
  unknown: 3,
};

/** Artifacts written before A6 carry `state`; each old label reads as the role it implied. */
const LEGACY_STATE_ROLE: Readonly<Record<string, EntityRole>> = {
  compromised: "affected",
  "targeted-only": "affected",
  "attacker-controlled": "source",
  clean: "involved",
  unknown: "unknown",
};

/** An entity's role, from `role` or, on an older artifact, its `state`. Never a verdict. */
export function entityRole(entity: { role?: string; state?: string }): EntityRole {
  const raw = (entity.role ?? entity.state ?? "").trim().toLowerCase();
  return (ENTITY_ROLES as readonly string[]).includes(raw)
    ? (raw as EntityRole)
    : (LEGACY_STATE_ROLE[raw] ?? "unknown");
}
