// What to tell somebody whose part was closed by a guess.
import type { StepRepairDoubt } from "@openfea/cad";

export const REPAIRED_PART_NOTE = "The gaps of this part were closed here. Compare its shape with the real one before you rely on the results.";

/** What the check could not judge can still be meshed and solved. */
export const UNCHECKED_PART_NOTE = "Whether this part is a closed solid could not be checked. You can go on, but compare its shape with the real one before you rely on the results.";

const SENTENCES: Record<StepRepairDoubt, string> = {
  "several-new-faces": "More than one face was missing, and the new ones are a guess.",
  "curved-face": "A new face is curved, and the real one may have another shape.",
  "separate-pieces": "The open faces were in separate pieces, which may belong together.",
  "several-solids": "It became more than one body, and may have been meant as one.",
  "unread-faces": "Some faces are not complete in the file, so what is in their place is a guess.",
  "unplaced-bodies": "The file does not say where every body belongs, so some may be in the wrong place.",
  other: "Some of its shape is a guess."
};

/** One sentence per doubt. A project can come from a newer version, so a word that is not known here counts as a guess too. */
export function repairDoubtSentences(doubts: unknown): string[] {
  if (!Array.isArray(doubts)) return [];
  return [...new Set(doubts.map((doubt) => (Object.hasOwn(SENTENCES, String(doubt)) ? SENTENCES[doubt as StepRepairDoubt] : SENTENCES.other)))];
}
