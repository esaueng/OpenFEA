import type { Constraint, Load } from "@openfea/schema";
import { massKgForPayloadMaterial } from "@openfea/materials";
import { BEAM_PAYLOAD, BLOCK_SAMPLE_FACES } from "./blockSampleGeometry";
import type { SampleAnalysisType, SampleModelId } from "./lib/api";

type Vector = [number, number, number];

/** What holds a sample, what acts on it and how it is solved. components/sampleOptions.ts says the same in words. */
export interface SampleStudySetup {
  materialId: string;
  constraints: Constraint[];
  loads: Load[];
  /** Replaces the defaults of the analysis type. */
  solverSettings: Record<string, number | string>;
}

interface Adjustment {
  materialId?: string;
  force?: { newtons: number; direction: Vector };
  solverSettings?: Record<string, number | string>;
}

const ALUMINUM = "mat-aluminum-6061";
/** A stiff plastic: solid, so it needs no print settings, and slow enough for its vibration to be followed. */
const ACRYLIC = "mat-acrylic";
const PAYLOAD_MATERIAL = "payload-steel";

const DOWN: Vector = [0, -1, 0];
const SIDEWAYS: Vector = [1, 0, 0];

/** How each part is loaded unless its analysis asks for something else. Directions are in the drawn frame, Y up. */
const USUAL: Record<SampleModelId, Adjustment> = {
  bracket: { force: { newtons: 1_000, direction: SIDEWAYS } },
  plate: { materialId: ACRYLIC },
  cantilever: { force: { newtons: 500, direction: DOWN } },
  column: { force: { newtons: 4_000, direction: DOWN } }
};

const FOR_ANALYSIS: Partial<Record<SampleModelId, Partial<Record<SampleAnalysisType, Adjustment>>>> = {
  bracket: {
    // The push meets the bending mode near 3,700 Hz; the one near 3,500 Hz moves across it.
    harmonic_response: { force: { newtons: 100, direction: SIDEWAYS }, solverSettings: { maximumFrequency: 6_000 } }
  },
  cantilever: {
    // Its bending frequencies near 600 and 3,500 Hz lie inside the sweep, and the bar stays below yield at both.
    harmonic_response: { force: { newtons: 50, direction: DOWN }, solverSettings: { maximumFrequency: 4_500 } }
  },
  column: {
    // It sways 31 times a second: 32 steps and 6 saved frames in each sway, with a frame close to the first peak at 16 ms.
    dynamic_structural: {
      materialId: ACRYLIC,
      force: { newtons: 10, direction: SIDEWAYS },
      solverSettings: { loadProfile: "step", timeStep: 0.001, outputInterval: 0.005, endTime: 0.1 }
    }
  }
};

export function sampleStudySetup(sample: SampleModelId, analysisType: SampleAnalysisType): SampleStudySetup {
  const { materialId = ALUMINUM, force, solverSettings = {} } = { ...USUAL[sample], ...FOR_ANALYSIS[sample]?.[analysisType] };
  if (analysisType === "steady_state_thermal") {
    return { materialId, constraints: [heldTemperature()], loads: [heatFlux()], solverSettings };
  }
  const loads = analysisType === "modal_analysis" ? [] : [force ? forceLoad(sample, force.newtons, force.direction) : payloadLoad()];
  return { materialId, constraints: [fixedSupport()], loads, solverSettings };
}

function fixedSupport(): Constraint {
  return { id: "constraint-fixed-face", type: "fixed", selectionRef: "selection-fixed-face", parameters: {}, status: "complete" };
}

function forceLoad(sample: SampleModelId, newtons: number, direction: Vector): Load {
  const face = sample === "bracket" ? undefined : BLOCK_SAMPLE_FACES[sample].find((candidate) => candidate.id === "face-load-top");
  return {
    id: "load-force",
    type: "force",
    selectionRef: "selection-load-face",
    parameters: { value: newtons, units: "N", direction, ...(face ? { applicationPoint: face.center } : {}) },
    status: "complete"
  };
}

function payloadLoad(): Load {
  const { center, volumeM3 } = BEAM_PAYLOAD;
  return {
    id: "load-payload",
    type: "gravity",
    selectionRef: "selection-load-face",
    parameters: {
      value: massKgForPayloadMaterial(PAYLOAD_MATERIAL, volumeM3),
      units: "kg",
      direction: DOWN,
      applicationPoint: center,
      payloadMaterialId: PAYLOAD_MATERIAL,
      payloadVolumeM3: volumeM3,
      payloadMassMode: "material",
      payloadObject: {
        id: "payload-display-plate",
        label: "end payload mass",
        center,
        volumeM3,
        volumeSource: "bounds-fallback",
        volumeStatus: "estimated"
      }
    },
    status: "complete"
  };
}

function heldTemperature(): Constraint {
  return {
    id: "constraint-reference-temperature",
    type: "prescribed_temperature",
    selectionRef: "selection-fixed-face",
    parameters: { value: 20, units: "°C" },
    status: "complete"
  };
}

function heatFlux(): Load {
  return {
    id: "load-surface-heat-flux",
    type: "heat_flux",
    selectionRef: "selection-load-face",
    parameters: { value: 10_000, units: "W/m²", direction: DOWN, directionMode: "opposite_normal" },
    status: "complete"
  };
}
