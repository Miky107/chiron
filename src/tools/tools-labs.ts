import { z } from "zod";
import { EVIDENCE_KINDS, LAB_FORMATS, LAB_VISIBILITY, recordId, runnerPrefix, slug, sourceRef } from "../domain/schema.js";
import { addEvidence } from "../storage/evidence.js";
import { createLab, getLab } from "../storage/labs.js";
import { createProofLadder } from "../storage/proofs.js";
import { append, ctx, read, tool, withSel, type Tool } from "./common.js";

const proofStep = z.object({ claim: z.string().min(1).max(1000), justification: z.string().min(1).max(500) }).strict();

/** Code labs, proof ladders and non-text evidence (PDFs, photos, notebooks). */
export const LAB_TOOLS: Tool[] = [
  tool({
    name: "chiron_lab_create", title: "Create a code-practice lab", annotations: append,
    description: "Use to set up code practice (predict_output, trace, parsons, fill_gap, modify, write_to_tests, kata, debug, primm). Writes learner files to a lab folder; hidden tests and the reference solution go to .chiron/labs only. Detects the toolchain, writes a missing Cargo.toml or pytest config, and returns the test command; with no toolchain on PATH the lab is still written and its tests are marked not_run. Never runs code.",
    shape: withSel({
      competency: slug, format: z.enum(LAB_FORMATS), title: z.string().min(1).max(200).optional(),
      item_id: recordId.optional().describe("Item this lab belongs to (a tests-mode check)."),
      language: z.string().min(1).max(40).optional().describe("python, javascript, typescript, rust, go, cpp or haskell. Otherwise detected from marker files, then file extensions, then PATH."),
      dir: z.string().min(1).max(512).optional().describe("Project-relative lab folder. Default labs/<competency>/<NN>-<title>."),
      runner_prefix: runnerPrefix.optional().describe("Put in front of every test command when the toolchain comes from elsewhere, e.g. \"nix shell nixpkgs#cargo -c\". Default: the project's settings.runner_prefix."),
      files: z.array(z.object({
        path: z.string().min(1).max(512).describe("Relative to the lab folder."),
        content: z.string().max(200_000),
        visibility: z.enum(LAB_VISIBILITY).describe("learner: written to the lab folder; hidden: tests the learner does not see; reference: the solution, kept out of view."),
      }).strict()).max(50),
    }),
    run: async (rt, a, o) => createLab(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_lab_get", title: "Get a lab", annotations: read,
    description: "Use before running a lab's tests: its folder, toolchain, test commands and file lists. Hidden and reference contents are not returned; read them from .chiron/labs/<id> only to grade, never to show before an attempt.",
    shape: withSel({ lab_id: recordId }),
    run: async (rt, a, o) => ({ lab: await getLab(await ctx(rt, a, o), a.lab_id) }),
  }),
  tool({
    name: "chiron_proof_ladder", title: "Set up practice for a proof", annotations: append,
    description: "Use when the learner is learning a proof or theorem. Creates the fixed sequence (explain each line of the worked proof, rebuild it from a faded skeleton, write it whole, find the flaw in a broken variant) as linked activities, plus key-idea, rebuild and flaw items whose answers stay with you. Never show the full proof before the learner tries a stage.",
    shape: withSel({
      competency: slug, title: z.string().min(1).max(200), statement: z.string().min(1).max(2000).describe("What is proved."),
      steps: z.array(proofStep).min(2).max(40).describe("The correct proof, one claim per step with the reason it follows."),
      key_idea: z.string().min(1).max(500).describe("The proof's key idea in one sentence."),
      blank_steps: z.array(z.number().int().min(0)).max(40).optional().describe("0-based steps whose claim is blanked in the skeleton; default every other step. Justifications are always blanked."),
      flawed: z.object({ steps: z.array(proofStep).min(2).max(40), flaw_step: z.number().int().min(0).describe("0-based index of the faulty step."), flaw_reason: z.string().min(1).max(500) }).strict().optional()
        .describe("A variant with one planted error, used only after the rebuild succeeds."),
      sources: z.array(sourceRef).max(20).optional(),
    }),
    run: async (rt, a, o) => createProofLadder(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_evidence_add", title: "Attach a PDF, photo or other evidence", annotations: append,
    description: "Use when the learner's work is a PDF, a photo of handwriting, a notebook or audio. Pins the file by hash, counts PDF pages, rejects a fake PDF, and stores your transcription with its fidelity and unreadable regions. Adding the same file again returns the existing record. Transcribe before assessing; never guess at illegible marks.",
    shape: withSel({
      path: z.string().min(1).max(1024), kind: z.enum(EVIDENCE_KINDS).optional(), attempt_id: recordId.optional(), activity_id: recordId.optional(),
      allow_external: z.boolean().optional().describe("Permit a file outside the project, only with the user's permission; refused over HTTP."),
      preserve: z.boolean().optional().describe("Keep a read-only copy under .chiron/snapshots."),
      accept_unverified: z.boolean().optional().describe("Store a file that failed validation (e.g. a broken PDF), with a warning."),
      allow_large: z.boolean().optional().describe("Accept a file over 50 MB (a scanned book, a long recording); 1 GB is the hard limit."),
      transcription_text: z.string().min(1).max(20_000).optional(), transcription_by: z.enum(["agent", "learner", "tool"]).optional(),
      transcription_fidelity: z.enum(["verbatim", "partial", "summary"]).optional(),
      unreadable_regions: z.array(z.string().min(1).max(300)).max(50).optional().describe("e.g. \"page 2, lines 4-6\"."),
      note: z.string().max(2000).optional(),
    }),
    run: async (rt, a, o) => addEvidence(await ctx(rt, a, o), a),
  }),
];
