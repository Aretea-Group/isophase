import { Type, type Static } from "@earendil-works/pi-ai";
import { BANDS, BENIGN_BASES, CITATION_MARKER, ENTITY_ROLES } from "@soc/contracts";

/** How a citation is written, rendered from the one marker constant (PRD-15 D11). */
const CITE = `${CITATION_MARKER.open}q3${CITATION_MARKER.close}`;

const ENTITY_KINDS = ["account", "host", "ip", "domain", "app", "file", "other"] as const;
const ASKERS = ["user", "asset-owner", "admin", "t2"] as const;

function literals<const T extends readonly string[]>(values: T) {
  return values.map((value) => Type.Literal(value));
}

/**
 * The analyst-facing investigation result (PRD-2 §14).
 *
 * TypeBox rather than Zod because this doubles as the `submit_investigation` tool's parameter
 * schema, and pi-agent-core types `AgentTool.parameters` as a TypeBox `TSchema` with no Zod path.
 * Pi validates arguments against it before the tool executes, so every bound below is enforced for
 * free and a violation reaches the model as a correctable tool error (ADR 005).
 *
 * `additionalProperties: false` matters: PRD-2 §14 requires unknown properties to be rejected.
 *
 * Two amendments to PRD-2 §14/§15, recorded in ADR 005 §1:
 *
 * `impact` was added because a single TP/FP axis cannot express "the detection is real but its
 * significance is unknowable" — which is exactly what the calibration scenario tests, and what an
 * investigation got wrong by answering TP 95%. The scenario fixtures have always carried `verdict`
 * and `impact` as separate fields; collapsing them into one number lost information the agent was
 * already reasoning about in prose.
 *
 * `nextAction` was replaced by `researchDone`. Nothing scored the recommended action, PRD-2 §15
 * already excludes a remediation plan from scope, and it was the field that overran its length
 * limit in a live run and cost a turn to correct. `researchDone` earns its place differently: it
 * records the negative space. "Checked X, found nothing" is a materially different claim from never
 * having checked X, and both observed failures turn on that distinction — one hinged on absent
 * corroboration, the other on a line of enquiry never opened. Coverage is visible in the trace, but
 * traces are optional and the artifact is what evaluation reads.
 */
export const InvestigationSummarySchema = Type.Object(
  {
    tpPercent: Type.Integer({
      minimum: 0,
      maximum: 100,
      description: "Likelihood that the activity is malicious. Must sum to 100 with fpPercent.",
    }),
    tpReason: Type.String({
      minLength: 1,
      maxLength: 500,
      description: `The strongest evidence that the activity is malicious, stated even when this side lost. Cite the steps it rests on inline, e.g. ${CITE}.`,
    }),
    fpPercent: Type.Integer({
      minimum: 0,
      maximum: 100,
      description: "Likelihood that the activity is not malicious. Must sum to 100 with tpPercent.",
    }),
    fpReason: Type.String({
      minLength: 1,
      maxLength: 500,
      description: `The strongest evidence that the activity is not malicious, stated even when this side lost. Cite the steps it rests on inline, e.g. ${CITE}.`,
    }),
    whatHappened: Type.String({
      minLength: 1,
      maxLength: 1000,
      description:
        "What actually happened, for an analyst who has not seen the alert. Name the accounts, hosts, addresses and times that matter.",
    }),
    impact: Type.Union(
      [
        Type.Literal("none"),
        Type.Literal("contained"),
        Type.Literal("confirmed-compromise"),
        Type.Literal("unknown"),
      ],
      {
        description:
          "What the activity actually achieved, independent of whether it was malicious. 'none' = attempted and failed; 'contained' = succeeded but was stopped or reverted; 'confirmed-compromise' = achieved something that matters; 'unknown' = the available telemetry cannot say.",
      },
    ),
    keyEvidence: Type.Array(Type.String({ minLength: 1, maxLength: 500 }), {
      minItems: 1,
      maxItems: 6,
      description: `The telemetry facts the assessment rests on, each written '<Table>: <fact> <id>' and citing the query it came from, e.g. 'AWSCloudTrail: bob.jones made five read-only calls ${CITE}'. A web page, documentation, a schema description or a vendor's or Sentinel's own status is context, never evidence: cite it in a reason, not here.`,
    }),
    researchDone: Type.Array(Type.String({ minLength: 1, maxLength: 300 }), {
      minItems: 1,
      maxItems: 8,
      description: `What you actually checked, including lines of enquiry that came back empty, each citing its step, e.g. ${CITE}. An analyst needs to know where you looked and found nothing, not only what you found.`,
    }),
    benignBasis: Type.Optional(
      Type.Union(literals(BENIGN_BASES), {
        description: `Required when tpPercent is ${BANDS.falsePositiveMax} or less: what the low call rests on. 'rule-misfire' = the rule fired on activity it should not match; 'authorised-activity' = positive evidence the activity was authorised; 'nothing-found' = the call rests only on finding nothing malicious, with no positive benign evidence.`,
      }),
    ),
    wouldFlip: Type.Optional(
      Type.Array(
        Type.Object(
          {
            expect: Type.String({
              minLength: 1,
              maxLength: 36,
              description:
                "An observation you would expect if your call were wrong (at 41-59: one that would settle it).",
            }),
            status: Type.Union([Type.Literal("not-seen"), Type.Literal("not-checked")], {
              description:
                "'not-seen' = a query looked for it and found nothing; 'not-checked' = no query looked.",
            }),
            cite: Type.Optional(
              Type.String({
                pattern: "^[qw][1-9][0-9]*$",
                description: "For 'not-seen': the id of the step that looked, e.g. q3.",
              }),
            ),
          },
          { additionalProperties: false },
        ),
        {
          maxItems: 3,
          description:
            "What would flip your call: up to three observations, each marked seen or not checked. The 'not-checked' ones are the analyst's to-do list.",
        },
      ),
    ),
    openQuestion: Type.Optional(
      Type.Object(
        {
          ask: Type.String({
            minLength: 1,
            maxLength: 85,
            description:
              "The one fact still unknown that would settle the call. A fact, not an action.",
          }),
          who: Type.Union(literals(ASKERS), { description: "Who can answer it." }),
        },
        { additionalProperties: false },
      ),
    ),
    entities: Type.Optional(
      Type.Array(
        Type.Object(
          {
            value: Type.String({ minLength: 1, maxLength: 128 }),
            kind: Type.Union(literals(ENTITY_KINDS)),
            role: Type.Union(literals(ENTITY_ROLES), {
              description:
                "The part it played in the activity, as the logs show it: 'affected' (the activity happened on or as it), 'source' (the activity came from it), 'involved' (in it some other way), 'unknown'. A role, not a judgement: say nothing about compromise.",
            }),
          },
          { additionalProperties: false },
        ),
        { maxItems: 8, description: "The entities in the activity, each with the part it played." },
      ),
    ),
  },
  { additionalProperties: false },
);

export type InvestigationSummary = Static<typeof InvestigationSummarySchema>;

/**
 * The one rule TypeBox cannot express (PRD-2 §14).
 *
 * Checked in tool execution and thrown, so an invalid submission does not complete the
 * investigation and the agent can correct and resubmit (PRD-2 §16).
 */
export function assertPercentagesSumTo100(summary: InvestigationSummary): void {
  assertSum(summary);
}

/**
 * The conditional rule TypeBox cannot express either (PRD-15 D8): at or below the false-positive
 * bound, the call must say what it rests on. Thrown like the sum rule, so a missing basis costs one
 * correctable resubmission rather than a run.
 */
export function assertBenignBasis(summary: InvestigationSummary): void {
  if (summary.tpPercent <= BANDS.falsePositiveMax && summary.benignBasis === undefined) {
    throw new Error(
      `benignBasis is required when tpPercent is ${BANDS.falsePositiveMax} or less, got tpPercent ${summary.tpPercent} with no benignBasis. Resubmit with benignBasis 'rule-misfire', 'authorised-activity' or 'nothing-found'.`,
    );
  }
}

function assertSum(summary: InvestigationSummary): void {
  const total = summary.tpPercent + summary.fpPercent;
  if (total !== 100) {
    throw new Error(
      `tpPercent + fpPercent must equal 100, got ${summary.tpPercent} + ${summary.fpPercent} = ${total}. Resubmit with percentages that sum to 100.`,
    );
  }
}
