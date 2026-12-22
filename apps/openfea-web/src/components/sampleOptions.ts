import type { SampleAnalysisType, SampleModelId } from "../lib/api";

export interface SampleOption {
  id: SampleModelId;
  title: string;
  shortTitle: string;
  description: string;
  thumbnail: "bracket" | "beam" | "cantilever" | "column";
}

/** One part set up for one analysis. The setup itself is in sampleStudies.ts. */
export interface SampleStudyOption extends SampleOption {
  analysisType: SampleAnalysisType;
  /** What holds the part. */
  support: string;
  /** What acts on it, or what is asked of it. */
  load: string;
  /** What the result teaches, in one plain line. */
  lesson: string;
}

export const SAMPLE_OPTIONS: SampleOption[] = [
  {
    id: "bracket",
    title: "Bracket Demo",
    shortTitle: "Bracket",
    description: "Mounting bracket with a stiffening rib.",
    thumbnail: "bracket"
  },
  {
    id: "plate",
    title: "Beam Demo",
    shortTitle: "Beam",
    description: "Thin plastic beam with a steel block on its free end.",
    thumbnail: "beam"
  },
  {
    id: "cantilever",
    title: "Cantilever Demo",
    shortTitle: "Cantilever",
    description: "Square bar held at one end, the textbook bending case.",
    thumbnail: "cantilever"
  },
  {
    id: "column",
    title: "Column Demo",
    shortTitle: "Column",
    description: "Thin, tall post standing on its base.",
    thumbnail: "column"
  }
];

type SampleStudyWords = Pick<SampleStudyOption, "support" | "load" | "lesson">;

const BASE_HELD = "Base held";
const END_HELD = "One end held";
const MODES = "6 natural modes";
const COOLED = "20 °C reference";
const HEATED = "10 kW/m² heat flux";

/** The combinations on offer: each part only with the analyses it teaches something about. The first of each is the one to try first. */
const SAMPLE_STUDIES: Record<SampleAnalysisType, Partial<Record<SampleModelId, SampleStudyWords>>> = {
  static_stress: {
    bracket: { support: BASE_HELD, load: "1,000 N sideways at the top", lesson: "Where the stress is highest, and why the value in a sharp inside corner needs a second look." },
    plate: { support: END_HELD, load: "1.4 kg block on the free end", lesson: "A part can be far from breaking and still sag too much." },
    cantilever: { support: END_HELD, load: "500 N down on the free end", lesson: "Bending stress grows toward the held end. The deflection matches the beam formula." }
  },
  linear_buckling: {
    column: { support: BASE_HELD, load: "4,000 N down on the top", lesson: "A slender post folds sideways long before its material is overstressed." }
  },
  modal_analysis: {
    bracket: { support: BASE_HELD, load: MODES, lesson: "The frequencies at which the bracket rings, and how it moves at each." },
    cantilever: { support: END_HELD, load: MODES, lesson: "A square bar bends equally easily two ways, so its bending frequencies come in pairs." }
  },
  harmonic_response: {
    cantilever: { support: END_HELD, load: "50 N shaking the free end, 0 to 4,500 Hz", lesson: "A small shaking force does the most when it meets the bar's own frequency: about 25 times its steady effect." },
    bracket: { support: BASE_HELD, load: "100 N shaking the top, 0 to 6,000 Hz", lesson: "A stiff part resonates far above motor speeds, so slow shaking acts like a steady load." }
  },
  dynamic_structural: {
    column: { support: BASE_HELD, load: "10 N pushed sideways at once", lesson: "A sudden push bends the post almost twice as far as the same push applied slowly." },
    cantilever: { support: END_HELD, load: "500 N building up over 0.1 s", lesson: "A load that builds up slowly acts like a steady one." }
  },
  steady_state_thermal: {
    bracket: { support: COOLED, load: HEATED, lesson: "How heat runs from the hot top to the cool base, and where the temperature drops fastest." },
    cantilever: { support: COOLED, load: HEATED, lesson: "Along an even bar the temperature falls in a straight line from the hot end to the cool one." }
  }
};

export function sampleOptionFor(id: SampleModelId): SampleOption {
  return SAMPLE_OPTIONS.find((option) => option.id === id) ?? SAMPLE_OPTIONS[0]!;
}

export function sampleStudiesFor(analysisType: SampleAnalysisType): SampleStudyOption[] {
  return (Object.entries(SAMPLE_STUDIES[analysisType]) as Array<[SampleModelId, SampleStudyWords]>)
    .map(([id, words]) => ({ ...sampleOptionFor(id), ...words, analysisType }));
}

/** The sample of `id` for this analysis, or the one to try first when that part is not offered for it. */
export function sampleStudyFor(id: SampleModelId, analysisType: SampleAnalysisType): SampleStudyOption {
  const studies = sampleStudiesFor(analysisType);
  return studies.find((option) => option.id === id) ?? studies[0]!;
}
