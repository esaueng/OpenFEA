import { expect, test } from "vitest";
import { repairDoubtSentences } from "./repairDoubts";

test("says every doubt of a repair once, in plain words", () => {
  expect(repairDoubtSentences(["several-new-faces", "curved-face", "curved-face"])).toEqual([
    "More than one face was missing, and the new ones are a guess.",
    "A new face is curved, and the real one may have another shape."
  ]);
});

test("takes a doubt it does not know for a guess, and no list for none", () => {
  expect(repairDoubtSentences(["from-a-newer-version", "other", "toString"])).toEqual(["Some of its shape is a guess."]);
  expect([undefined, null, "several-new-faces", []].map(repairDoubtSentences)).toEqual([[], [], [], []]);
});
