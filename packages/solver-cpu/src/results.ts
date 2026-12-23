import {
  assembleNodalLoadVectorWithDiagnostics,
  assertProductionSurfaceFieldInvariant,
  connectedComponents,
  createCoreResultField,
  finiteExtrema,
  OPENFEA_CORE_VERSION,
  nodesPerElement,
  solverSurfaceMeshFromModel,
  solverSurfaceWithOwners,
  validateProductionSurfaceFieldInvariant,
  type BoundaryConditionJson,
  type CoreBucklingSolveResult,
  type CoreResultField,
  type CoreModalSolveResult,
  type CoreResultPeakLocations,
  type CoreSolveDiagnostics,
  type CoreSolveProvenance,
  type CoreStructuralSolveResult,
  type CoreVolumeField,
  type CoreVolumeResult,
  type CoreVolumeState,
  type LoadJson,
  type NormalizedOpenFEAModel,
  type SolverSurfaceMesh
} from "@openfea/core";
import type { BucklingSolveResult } from "./buckling";
import { cyclicVonMises } from "./cycle";
import { computePrincipalStressMeasures, computeVonMisesStress } from "./element";
import type { HarmonicSolveResult } from "./harmonic";
import type { NonlinearDiagnostics, NonlinearResult } from "./nonlinear";
import { nodalStressReader, smoothNodalStress } from "./recovery";
import { lengthToMmScale, lengthToMScale, stressToMpaScale, stressToPaScale } from "./units";
import { modesVolume, solidMeshOf, volumeScalar, volumeStressMeasures, volumeVectors, volumeVonMises, type SolidMesh } from "./volume";
import type { DynamicTet4CpuResult, DynamicTet4CpuDiagnostics, InterfaceNodalStress, ModalCpuDiagnostics, ModalCpuResult, StaticLinearTet4CpuResult, CpuSolverDiagnostics } from "./types";

export const SOLVER_CPU_VERSION = "0.1.5";

/** Largest size of the fields inside the part that one transient case keeps, about 80 frames of the largest model. */
export const TRANSIENT_VOLUME_BYTES = 64e6;

export function staticCoreResultFromSolve(
  model: NormalizedOpenFEAModel,
  result: StaticLinearTet4CpuResult,
  diagnostics: CpuSolverDiagnostics
): CoreStructuralSolveResult {
  const surface = surfaceByMaterial(model);
  const surfaceStress = recoverSurfaceStress(model, surface.surfaceMesh, surface.surfaceMaterials, result, diagnostics.visualizationSmoothing);
  return structuralCoreResult(model, surface, {
    solver: "opencae-core-sparse-tet",
    displacement: result.displacement,
    reactionForce: result.reactionForce,
    elementStress: result,
    surfaceStress,
    volumeStress: (solid) => volumeStressMeasures(model, solid, surfaceStress.stressAt),
    diagnostics
  });
}

/**
 * Amplitudes at the frequency of the largest response. Displacement vectors
 * show the moment the most mobile node is farthest out.
 */
export function harmonicCoreResultFromSolve(
  model: NormalizedOpenFEAModel,
  { points, fields: [field], diagnostics }: Extract<HarmonicSolveResult, { ok: true }>
): CoreStructuralSolveResult {
  const { surfaceMesh, surfaceMaterials } = surfaceByMaterial(model);
  const inPhase = nodalStressReader(model, field.stress.real);
  const behind = nodalStressReader(model, field.stress.quadrature);
  const amplitudeAt = (node: number, material: number) => cyclicVonMises(inPhase(node, material), behind(node, material));
  const lengthScale = lengthToMmScale(model);
  const result = structuralCoreResult(model, { surfaceMesh, surfaceMaterials }, {
    solver: "opencae-core-harmonic-tet",
    displacement: field.shape,
    displacementMagnitude: field.displacementAmplitude,
    reactionForce: field.reactionForce,
    elementStress: field.elementStress,
    surfaceStress: {
      vonMises: Float64Array.from(surfaceMesh.nodeMap, (node, index) => amplitudeAt(node, surfaceMaterials[index])),
      source: "volume_weighted_nodal_recovery"
    },
    volumeStress: (solid) => [volumeVonMises(model, solid, amplitudeAt)],
    diagnostics: { id: "harmonic-solve-diagnostics", ...diagnostics }
  });
  result.analysisType = "harmonic_response";
  result.summary.frequencyResponse = {
    analysisType: "harmonic_response",
    method: "mode_superposition",
    dampingRatio: diagnostics.dampingRatio,
    minimumHz: points[0].frequencyHz,
    maximumHz: points[points.length - 1].frequencyHz,
    frequenciesHz: points.map((point) => point.frequencyHz),
    displacementAmplitudes: points.map((point) => point.peakDisplacement * lengthScale),
    displacementUnits: "mm",
    peakFrequencyHz: field.frequencyHz,
    modeFrequenciesHz: diagnostics.modeFrequenciesHz,
    ...(diagnostics.warning ? { warning: diagnostics.warning } : {})
  };
  return result;
}

/** Adds what contact and yielding did to the static result of the final state. */
export function nonlinearCoreResultFromSolve(
  model: NormalizedOpenFEAModel,
  result: NonlinearResult,
  { nonlinear }: { nonlinear: NonlinearDiagnostics }
): CoreStructuralSolveResult {
  const base = staticResult(result);
  const surfaceMesh = base.surfaceMesh!;
  const provenance = coreProvenance(model, "opencae-core-nonlinear-tet");
  const onSurface = (values: Float64Array, scale: number) => surfaceMesh.nodeMap.map((node) => values[node] * scale);
  const fields = [...base.fields];
  let { volume } = base;
  if (result.contactPressure) {
    fields.push(createCoreResultField({
      id: "contact-pressure-surface",
      type: "contact_pressure",
      location: "node",
      values: onSurface(result.contactPressure, stressToMpaScale(model)),
      units: "MPa",
      surfaceMeshRef: surfaceMesh.id,
      visualizationSource: "mortar_contact_pressure"
    }));
  }
  if (result.plasticStrain) {
    fields.push(createCoreResultField({
      id: "plastic-strain-surface",
      type: "plastic_strain",
      location: "node",
      values: onSurface(result.plasticStrain, 1),
      units: "ratio",
      surfaceMeshRef: surfaceMesh.id,
      visualizationSource: "volume_weighted_equivalent_plastic_strain"
    }));
    const solid = solidMeshOf(model);
    if (volume && solid) {
      const strain = volumeScalar(solid, { type: "plastic_strain", units: "ratio" }, result.plasticStrain);
      volume = { ...volume, states: volume.states.map((state) => ({ ...state, fields: [...state.fields, strain] })) };
    }
  }
  const length = lengthToMmScale(model);
  const strainAt = nonlinear.plasticity?.maxPlasticStrainAt;
  return {
    ...base,
    fields,
    ...(volume ? { volume } : {}),
    provenance,
    diagnostics: [
      ...base.diagnostics.map((entry) => isCoreSolveDiagnostics(entry) ? { ...entry, solverMethod: provenance.solver } : entry),
      { id: "nonlinear-solve-diagnostics", ...nonlinear }
    ],
    summary: {
      ...base.summary,
      provenance,
      nonlinear: {
        loadSteps: nonlinear.loadSteps.length,
        loadFraction: nonlinear.loadFraction,
        ...(nonlinear.contact ? {
          contacts: nonlinear.contact.pairs.map((pair) => ({
            source: pair.source,
            target: pair.target,
            force: pair.force,
            normalForce: pair.normalForce,
            ...(pair.frictionForce ? { frictionForce: pair.frictionForce } : {}),
            areaInContact: pair.areaInContact * length ** 2,
            totalArea: pair.totalArea * length ** 2,
            maximumPressure: pair.maximumPressure * stressToMpaScale(model),
            maximumGap: pair.maximumGap * length,
            ...(pair.slidingFraction !== undefined ? { slidingFraction: pair.slidingFraction } : {})
          }))
        } : {}),
        ...(nonlinear.plasticity ? {
          plasticity: {
            maxPlasticStrain: nonlinear.plasticity.maxPlasticStrain,
            yieldedElements: nonlinear.plasticity.yieldedElements,
            elementCount: model.counts.elements,
            ...(strainAt ? { maxPlasticStrainAt: { elementIndex: strainAt.elementIndex, pointMm: strainAt.point.map((value) => value * length) as [number, number, number] } } : {})
          }
        } : {}),
        loadStepHistory: nonlinear.loadSteps.map(({ loadFraction, maxDisplacement, maxPlasticStrain }) => ({
          loadFraction,
          maxDisplacement: maxDisplacement * length,
          ...(maxPlasticStrain !== undefined ? { maxPlasticStrain } : {})
        })),
        ...(nonlinear.warning ? { warning: nonlinear.warning } : {})
      }
    }
  };
}

function staticResult(result: StaticLinearTet4CpuResult): CoreStructuralSolveResult {
  if (!result.coreResult) throw new Error("A static solution must carry its core result.");
  return result.coreResult;
}

function isCoreSolveDiagnostics(entry: unknown): entry is CoreSolveDiagnostics {
  return typeof entry === "object" && entry !== null && (entry as { id?: unknown }).id === "core-solve-diagnostics";
}

/** A structural solution at one moment, in solver units. */
type StructuralSolution = {
  solver: CoreSolveProvenance["solver"];
  displacement: Float64Array;
  /** Per node, when it is not the length of `displacement`. */
  displacementMagnitude?: Float64Array;
  reactionForce: Float64Array;
  elementStress: Pick<StaticLinearTet4CpuResult, "vonMises" | "vonMisesPeak" | "vonMisesPeakNode">;
  surfaceStress: SurfaceStress;
  /** The stress of `surfaceStress` throughout the part, by the same averaging. */
  volumeStress: (solid: SolidMesh) => CoreVolumeField[];
  diagnostics: object;
};

/** Marks element fields made from the highest von Mises stress in each element, not from its average. */
const ELEMENT_PEAK_SOURCE = "element_peak_von_mises";

function structuralCoreResult(
  model: NormalizedOpenFEAModel,
  { surfaceMesh, surfaceMaterials }: { surfaceMesh: SolverSurfaceMesh; surfaceMaterials: number[] },
  solution: StructuralSolution
): CoreStructuralSolveResult {
  const { displacement, elementStress, surfaceStress } = solution;
  // Report the unaveraged element-peak von Mises: for Tet4 this is the centroid value
  // (legacy behavior); for Tet10 the in-element field is linear and node sampling
  // recovers the outer-fiber stress that centroid-only maxima clip on coarse meshes.
  const peakStress = elementStress.vonMisesPeak ?? elementStress.vonMises;
  const rawMaxStress = maxAbs(peakStress);
  const safetyFactor = computeSafetyFactor(model, peakStress);
  const provenance = coreProvenance(model, solution.solver);
  const rawMaxDisplacement = solution.displacementMagnitude ? maxAbs(solution.displacementMagnitude) : maxNodeVectorNorm(displacement);
  const reactionForce = vectorSumMagnitude(solution.reactionForce);
  const displacementScale = lengthToMmScale(model);
  const stressScale = stressToMpaScale(model);
  const displayMaxStress = rawMaxStress * stressScale;
  const displayMaxDisplacement = rawMaxDisplacement * displacementScale;
  const magnitude = solution.displacementMagnitude;
  const displacementSurfaceField = createCoreResultField({
    id: "displacement-surface",
    type: "displacement",
    location: "node",
    values: magnitude
      ? surfaceMesh.nodeMap.map((node) => magnitude[node] * displacementScale)
      : surfaceVectorMagnitudes(surfaceMesh, displacement, displacementScale),
    vectors: surfaceNodeVectors(surfaceMesh, displacement, displacementScale),
    units: "mm",
    surfaceMeshRef: surfaceMesh.id,
    visualizationSource: "surface_displacement_vector"
  });
  const stressSurfaceField = createCoreResultField({
    id: "stress-surface",
    type: "stress",
    component: "von_mises",
    location: "node",
    values: scaleValues(surfaceStress.vonMises, stressScale),
    ...(surfaceStress.tensors ? { tensorValues: scaleValues(surfaceStress.tensors, stressScale) } : {}),
    units: "MPa",
    surfaceMeshRef: surfaceMesh.id,
    visualizationSource: surfaceStress.source,
    engineeringSource: "raw_element_von_mises"
  });
  const fields: CoreResultField[] = [
    displacementSurfaceField,
    stressSurfaceField,
    ...(surfaceStress.tensors ? principalStressSurfaceFields(surfaceMesh, surfaceStress.tensors, stressScale) : []),
    createCoreResultField({
      id: "stress-von-mises-element",
      type: "stress",
      component: "von_mises",
      location: "element",
      values: scaleValues(peakStress, stressScale),
      units: "MPa",
      meshRef: "solver-volume",
      engineeringSource: ELEMENT_PEAK_SOURCE
    })
  ];
  if (hasYieldStrength(model)) {
    fields.push(
      createCoreResultField({
        id: "safety-factor",
        type: "safety_factor",
        location: "element",
        values: safetyFactor,
        units: "ratio",
        meshRef: "solver-volume",
        engineeringSource: ELEMENT_PEAK_SOURCE
      }),
      createCoreResultField({
        id: "safety-factor-surface",
        type: "safety_factor",
        location: "node",
        values: nodalSafetyFactorValues(yieldStrengths(model, surfaceMaterials), surfaceStress.vonMises),
        units: "ratio",
        surfaceMeshRef: surfaceMesh.id,
        visualizationSource: "nodal_yield_over_recovered_von_mises",
        engineeringSource: "raw_element_von_mises"
      })
    );
  }

  const stressDiagnostic = stressVisualizationDiagnostic(
    model,
    surfaceMesh,
    stressSurfaceField,
    displacementSurfaceField,
    solution.reactionForce,
    displayMaxStress
  );
  const coreDiagnostics = coreSolveDiagnostics(
    model,
    provenance,
    surfaceMesh,
    stressDiagnostic,
    solution.reactionForce,
    rawMaxStress,
    rawMaxDisplacement
  );
  const resultDiagnostics: unknown[] = [{ ...solution.diagnostics }, coreDiagnostics, stressDiagnostic];
  if (rawMaxDisplacement === 0 && reactionForce > 1e-12) {
    resultDiagnostics.push({
      id: "zero-displacement-nonzero-load",
      severity: "warning",
      source: "solver",
      message: "Displacement is exactly zero even though the solved reaction force is nonzero."
    });
  }
  const coreResult: CoreStructuralSolveResult = {
    summary: {
      maxStress: displayMaxStress,
      maxStressUnits: "MPa",
      maxDisplacement: displayMaxDisplacement,
      maxDisplacementUnits: "mm",
      safetyFactor: positiveMin(safetyFactor),
      reactionForce,
      reactionForceUnits: "N",
      provenance,
      ...peakLocationsEntry(staticPeakSurfaceLocations(model, surfaceMesh, { displacement, ...elementStress }, surfaceMaterials))
    },
    fields,
    surfaceMesh,
    ...structuralVolume(model, solution),
    diagnostics: resultDiagnostics,
    provenance,
    artifacts: {
      rawUnits: model.coordinateSystem.solverUnits,
      rawMaxStress,
      rawMaxDisplacement,
      rawElementVonMises: Array.from(elementStress.vonMises)
    }
  };
  assertProductionSurfaceFieldInvariant(coreResult, { requireDisplacementVectors: true });
  return coreResult;
}

function structuralVolume(model: NormalizedOpenFEAModel, solution: StructuralSolution): { volume?: CoreVolumeResult } {
  const solid = solidMeshOf(model);
  if (!solid) return {};
  const { field, displacement } = volumeVectors(
    solid,
    { type: "displacement", units: "mm" },
    solution.displacement,
    lengthToMmScale(model),
    solution.displacementMagnitude
  );
  return { volume: { mesh: solid.mesh, states: [{ fields: [...solution.volumeStress(solid), field], displacement }] } };
}

export function dynamicCoreResultFromSolve(
  model: NormalizedOpenFEAModel,
  result: DynamicTet4CpuResult,
  diagnostics: DynamicTet4CpuDiagnostics
): CoreStructuralSolveResult {
  const { surfaceMesh, surfaceMaterials } = surfaceByMaterial(model);
  const provenance = coreProvenance(model, "opencae-core-mdof-tet");
  const fields: CoreResultField[] = [];
  let latestSurfaceVonMises: number[] = [];
  let latestSurfaceDisplacement: number[] = [];
  let latestStressSurfaceField: CoreResultField | undefined;
  let latestDisplacementSurfaceField: CoreResultField | undefined;
  const displacementScale = lengthToMmScale(model);
  const stressScale = stressToMpaScale(model);
  const surfaceYield = hasYieldStrength(model) ? yieldStrengths(model, surfaceMaterials) : undefined;
  let peakFrame: { frame: DynamicTet4CpuResult["frames"][number]; surfaceStress: number } | undefined;
  for (const frame of result.frames) {
    const surfaceDisplacement = surfaceVectorMagnitudes(surfaceMesh, frame.displacement.values, displacementScale);
    const surfaceDisplacementVectors = surfaceNodeVectors(surfaceMesh, frame.displacement.values, displacementScale);
    const surfaceVelocity = surfaceVectorMagnitudes(surfaceMesh, frame.velocity.values, displacementScale);
    const surfaceAcceleration = surfaceVectorMagnitudes(surfaceMesh, frame.acceleration.values, displacementScale);
    const surfaceStress = recoverSurfaceStress(
      model,
      surfaceMesh,
      surfaceMaterials,
      { nodalStress: frame.nodalStress.values, interfaceNodalStress: frame.interfaceNodalStress },
      diagnostics.visualizationSmoothing
    );
    const surfaceVonMises = scaleValues(surfaceStress.vonMises, stressScale);
    const peakSurfaceStress = maxAbs(surfaceStress.vonMises);
    if (!peakFrame || peakSurfaceStress > peakFrame.surfaceStress) peakFrame = { frame, surfaceStress: peakSurfaceStress };
    latestSurfaceVonMises = surfaceVonMises;
    latestSurfaceDisplacement = surfaceDisplacement;
    const displacementSurfaceField = createCoreResultField({
      id: `frame-${frame.frameIndex}-displacement-surface`,
      type: "displacement",
      location: "node",
      values: surfaceDisplacement,
      vectors: surfaceDisplacementVectors,
      units: "mm",
      surfaceMeshRef: surfaceMesh.id,
      frameIndex: frame.frameIndex,
      timeSeconds: frame.timeSeconds,
      visualizationSource: "surface_displacement_vector"
    });
    const stressSurfaceField = createCoreResultField({
      id: `frame-${frame.frameIndex}-stress-surface`,
      type: "stress",
      component: "von_mises",
      location: "node",
      values: surfaceVonMises,
      tensorValues: scaleValues(surfaceStress.tensors, stressScale),
      units: "MPa",
      surfaceMeshRef: surfaceMesh.id,
      frameIndex: frame.frameIndex,
      timeSeconds: frame.timeSeconds,
      visualizationSource: surfaceStress.source,
      engineeringSource: "raw_element_von_mises"
    });
    latestDisplacementSurfaceField = displacementSurfaceField;
    latestStressSurfaceField = stressSurfaceField;
    fields.push(
      displacementSurfaceField,
      createCoreResultField({
        id: `frame-${frame.frameIndex}-velocity`,
        type: "velocity",
        location: "node",
        values: surfaceVelocity,
        units: "mm/s",
        surfaceMeshRef: surfaceMesh.id,
        frameIndex: frame.frameIndex,
        timeSeconds: frame.timeSeconds,
        visualizationSource: "surface_velocity_magnitude"
      }),
      createCoreResultField({
        id: `frame-${frame.frameIndex}-acceleration`,
        type: "acceleration",
        location: "node",
        values: surfaceAcceleration,
        units: "mm/s^2",
        surfaceMeshRef: surfaceMesh.id,
        frameIndex: frame.frameIndex,
        timeSeconds: frame.timeSeconds,
        visualizationSource: "surface_acceleration_magnitude"
      }),
      stressSurfaceField,
      ...principalStressSurfaceFields(surfaceMesh, surfaceStress.tensors, stressScale, {
        idPrefix: `frame-${frame.frameIndex}-`,
        frameIndex: frame.frameIndex,
        timeSeconds: frame.timeSeconds
      }),
      createCoreResultField({
        id: `frame-${frame.frameIndex}-stress-von-mises-element`,
        type: "stress",
        component: "von_mises",
        location: "element",
        values: scaleValues((frame.vonMisesPeak ?? frame.vonMises).values, stressScale),
        units: "MPa",
        meshRef: "solver-volume",
        frameIndex: frame.frameIndex,
        timeSeconds: frame.timeSeconds,
        engineeringSource: ELEMENT_PEAK_SOURCE
      })
    );
    if (surfaceYield !== undefined) {
      fields.push(
        createCoreResultField({
          id: `frame-${frame.frameIndex}-safety-factor`,
          type: "safety_factor",
          location: "element",
          values: frame.safety_factor.values,
          units: "ratio",
          meshRef: "solver-volume",
          frameIndex: frame.frameIndex,
          timeSeconds: frame.timeSeconds,
          engineeringSource: ELEMENT_PEAK_SOURCE
        }),
        createCoreResultField({
          id: `frame-${frame.frameIndex}-safety-factor-surface`,
          type: "safety_factor",
          location: "node",
          values: nodalSafetyFactorValues(surfaceYield, surfaceStress.vonMises),
          units: "ratio",
          surfaceMeshRef: surfaceMesh.id,
          frameIndex: frame.frameIndex,
          timeSeconds: frame.timeSeconds,
          visualizationSource: "nodal_yield_over_recovered_von_mises",
          engineeringSource: "raw_element_von_mises"
        })
      );
    }
  }

  const latestReactionForce = result.frames.at(-1)?.reactionForce;
  const rawMaxDisplacement = diagnostics.peakDisplacement;
  const rawMaxStress = diagnostics.maxVonMisesStress;
  const displayMaxStress = rawMaxStress * stressScale;
  const displayMaxDisplacement = rawMaxDisplacement * displacementScale;
  const stressDiagnostic = stressVisualizationDiagnostic(
    model,
    surfaceMesh,
    latestStressSurfaceField ?? createCoreResultField({
      id: "stress-surface-empty",
      type: "stress",
      component: "von_mises",
      location: "node",
      values: latestSurfaceVonMises,
      units: "MPa",
      surfaceMeshRef: surfaceMesh.id,
      visualizationSource: diagnostics.visualizationSmoothing && (diagnostics.visualizationSmoothing.iterations ?? 0) > 0 && (diagnostics.visualizationSmoothing.alpha ?? 0) > 0
        ? "volume_weighted_nodal_recovery_laplacian_smoothed"
        : "volume_weighted_nodal_recovery",
      engineeringSource: "raw_element_von_mises"
    }),
    latestDisplacementSurfaceField ?? createCoreResultField({
      id: "displacement-surface-empty",
      type: "displacement",
      location: "node",
      values: latestSurfaceDisplacement,
      units: "mm",
      surfaceMeshRef: surfaceMesh.id,
      visualizationSource: "surface_displacement_vector"
    }),
    latestReactionForce,
    displayMaxStress
  );

  const coreResult: CoreStructuralSolveResult = {
    summary: {
      maxStress: displayMaxStress,
      maxStressUnits: "MPa",
      maxDisplacement: displayMaxDisplacement,
      maxDisplacementUnits: "mm",
      safetyFactor: diagnostics.minSafetyFactor,
      reactionForce: result.frames.length > 0 ? vectorSumMagnitude(latestReactionForce) : 0,
      reactionForceUnits: "N",
      provenance,
      transient: {
        frameCount: diagnostics.frameCount,
        analysisType: "dynamic_structural",
        integrationMethod: "newmark_average_acceleration",
        dampingRatio: diagnostics.dampingRatio,
        startTime: diagnostics.startTime,
        endTime: diagnostics.endTime,
        timeStep: diagnostics.timeStep,
        outputInterval: diagnostics.outputInterval,
        loadProfile: diagnostics.loadProfile,
        peakDisplacement: displayMaxDisplacement,
        peakDisplacementTimeSeconds: peakDisplacementTime(result),
        peakVelocity: diagnostics.peakVelocity * displacementScale,
        peakAcceleration: diagnostics.peakAcceleration * displacementScale,
        ...(diagnostics.peakStressTimeSeconds !== undefined ? { peakStressTimeSeconds: diagnostics.peakStressTimeSeconds } : {}),
        ...(diagnostics.peakSupportForce !== undefined ? { peakReactionForce: diagnostics.peakSupportForce, peakReactionTimeSeconds: diagnostics.peakSupportForceTimeSeconds } : {})
      }
    },
    fields,
    ...(result.elementPeaks ? {
      elementPeaks: {
        vonMises: scaleValues(result.elementPeaks.vonMises, stressScale),
        ...(surfaceYield ? { safetyFactor: Array.from(result.elementPeaks.safetyFactor) } : {}),
        timeSeconds: Array.from(result.elementPeaks.timeSeconds)
      }
    } : {}),
    surfaceMesh,
    ...transientVolume(model, result.frames, peakFrame?.frame, diagnostics.visualizationSmoothing),
    diagnostics: [
      { ...diagnostics },
      coreSolveDiagnostics(model, provenance, surfaceMesh, stressDiagnostic, latestReactionForce, rawMaxStress, rawMaxDisplacement),
      stressDiagnostic
    ],
    provenance,
    artifacts: {
      rawUnits: model.coordinateSystem.solverUnits,
      rawMaxStress,
      rawMaxDisplacement
    }
  };
  if (latestStressSurfaceField && latestDisplacementSurfaceField) {
    assertProductionSurfaceFieldInvariant(coreResult, {
      stressFieldId: latestStressSurfaceField.id,
      displacementFieldId: latestDisplacementSurfaceField.id,
      requireDisplacementVectors: true
    });
  }
  return coreResult;
}

/**
 * Von Mises stress and displacement inside the part at every frame. When that
 * is too much to keep, only at the frame with the highest surface stress.
 */
function transientVolume(
  model: NormalizedOpenFEAModel,
  frames: DynamicTet4CpuResult["frames"],
  peakFrame: DynamicTet4CpuResult["frames"][number] | undefined,
  smoothing: CpuSolverDiagnostics["visualizationSmoothing"]
): { volume?: CoreVolumeResult } {
  const solid = solidMeshOf(model);
  if (!solid || !peakFrame) return {};
  const floatsPerNode = 5;
  const bytes = frames.length * solid.nodeMap.length * floatsPerNode * Float32Array.BYTES_PER_ELEMENT;
  const kept = bytes <= TRANSIENT_VOLUME_BYTES ? frames : [peakFrame];
  const states = kept.map((frame): CoreVolumeState => {
    const stressAt = nodalStressReader(model, smoothNodalStress(model, { nodalStress: frame.nodalStress.values, interfaceNodalStress: frame.interfaceNodalStress }, smoothing));
    const { field, displacement } = volumeVectors(solid, { type: "displacement", units: "mm" }, frame.displacement.values, lengthToMmScale(model));
    return {
      frameIndex: frame.frameIndex,
      fields: [volumeVonMises(model, solid, (node, material) => computeVonMisesStress(stressAt(node, material))), field],
      displacement
    };
  });
  return { volume: { mesh: solid.mesh, states } };
}

/** The solver surface mesh and the material index of each of its nodes. */
function surfaceByMaterial(model: NormalizedOpenFEAModel): { surfaceMesh: SolverSurfaceMesh; surfaceMaterials: number[] } {
  const { surfaceMesh, nodeBlocks } = solverSurfaceWithOwners(model);
  return { surfaceMesh, surfaceMaterials: nodeBlocks.map((block) => model.elementBlocks[block].materialIndex) };
}

/** Stress of each surface node in solver units, from which every surface measure is derived. */
type SurfaceStress = {
  /** Absent when no single tensor gives the measure, as for a peak over a cycle. */
  tensors?: Float64Array;
  vonMises: Float64Array;
  source: "volume_weighted_nodal_recovery" | "volume_weighted_nodal_recovery_laplacian_smoothed";
};

function recoverSurfaceStress(
  model: NormalizedOpenFEAModel,
  surfaceMesh: SolverSurfaceMesh,
  surfaceMaterials: number[],
  nodal: { nodalStress: Float64Array; interfaceNodalStress?: InterfaceNodalStress },
  smoothing: CpuSolverDiagnostics["visualizationSmoothing"]
): SurfaceStress & { tensors: Float64Array; stressAt: ReturnType<typeof nodalStressReader> } {
  const displayed = smoothNodalStress(model, nodal, smoothing);
  const stressAt = nodalStressReader(model, displayed);
  const tensors = new Float64Array(surfaceMesh.nodeMap.length * 6);
  const vonMises = new Float64Array(surfaceMesh.nodeMap.length);
  surfaceMesh.nodeMap.forEach((volumeNode, surfaceNode) => {
    assertValidSurfaceVolumeNode(surfaceMesh, volumeNode, surfaceNode);
    const stress = stressAt(volumeNode, surfaceMaterials[surfaceNode]);
    if (stress.length !== 6 || !stress.every(Number.isFinite)) {
      throw new Error(`Surface stress cannot read volume node ${volumeNode} for surface node ${surfaceNode}.`);
    }
    tensors.set(stress, surfaceNode * 6);
    vonMises[surfaceNode] = computeVonMisesStress(stress);
  });
  return {
    tensors,
    vonMises,
    stressAt,
    source: displayed.smoothed ? "volume_weighted_nodal_recovery_laplacian_smoothed" : "volume_weighted_nodal_recovery"
  };
}

function principalStressSurfaceFields(
  surfaceMesh: SolverSurfaceMesh,
  surfaceTensors: Float64Array,
  stressScale: number,
  metadata: { idPrefix?: string; frameIndex?: number; timeSeconds?: number } = {}
): CoreResultField[] {
  const measures = surfaceMesh.nodeMap.map((_volumeNode, surfaceNode) =>
    computePrincipalStressMeasures(surfaceTensors.subarray(surfaceNode * 6, surfaceNode * 6 + 6))
  );
  const shared = {
    type: "stress" as const,
    location: "node" as const,
    units: "MPa",
    surfaceMeshRef: surfaceMesh.id,
    visualizationSource: "volume_weighted_recovered_stress_tensor",
    engineeringSource: "combined_or_recovered_stress_tensor",
    ...(metadata.frameIndex !== undefined ? { frameIndex: metadata.frameIndex } : {}),
    ...(metadata.timeSeconds !== undefined ? { timeSeconds: metadata.timeSeconds } : {})
  };
  const idPrefix = metadata.idPrefix ?? "";
  return [
    createCoreResultField({ ...shared, id: `${idPrefix}stress-principal-max-surface`, component: "principal_max", values: measures.map((measure) => measure.principalMax * stressScale) }),
    createCoreResultField({ ...shared, id: `${idPrefix}stress-principal-min-surface`, component: "principal_min", values: measures.map((measure) => measure.principalMin * stressScale) }),
    createCoreResultField({ ...shared, id: `${idPrefix}stress-max-shear-surface`, component: "max_shear", values: measures.map((measure) => measure.maxShear * stressScale) })
  ];
}

export function modalCoreResultFromSolve(
  model: NormalizedOpenFEAModel,
  result: Pick<ModalCpuResult, "modes" | "massParticipation">,
  diagnostics: ModalCpuDiagnostics
): CoreModalSolveResult {
  const surfaceMesh = solverSurfaceMeshFromModel(model);
  const provenance = coreProvenance(model, "opencae-core-modal-tet");
  const fields = result.modes.map((mode) => modeShapeField(surfaceMesh, mode, { frequencyHz: mode.frequencyHz, eigenvalue: mode.eigenvalue }, "normalized_modal_eigenvector"));
  const warning = [diagnostics.partialConvergenceWarning, diagnostics.precisionLimitWarning]
    .filter((message): message is string => Boolean(message))
    .join(" ");
  return {
    analysisType: "modal_analysis",
    summary: {
      analysisType: "modal_analysis",
      requestedModeCount: diagnostics.requestedModeCount,
      convergedModeCount: result.modes.length,
      modes: result.modes.map((mode) => ({
        modeIndex: mode.modeIndex,
        frequencyHz: mode.frequencyHz,
        eigenvalue: mode.eigenvalue,
        scaledResidual: mode.scaledResidual,
        fieldId: `mode-${mode.modeIndex}-shape`
      })),
      ...(result.massParticipation ? { massParticipation: result.massParticipation } : {}),
      ...(warning ? { warning } : {}),
      provenance
    },
    fields,
    surfaceMesh,
    ...modesVolume(model, result.modes),
    diagnostics: [{ id: "modal-solve-diagnostics", ...diagnostics }],
    provenance,
    artifacts: { rawUnits: model.coordinateSystem.solverUnits }
  };
}

export function bucklingCoreResultFromSolve(
  model: NormalizedOpenFEAModel,
  { modes, reference, diagnostics }: Extract<BucklingSolveResult, { ok: true }>
): CoreBucklingSolveResult {
  const surfaceMesh = solverSurfaceMeshFromModel(model);
  const provenance = coreProvenance(model, "opencae-core-buckling-tet");
  const peakStress = reference.vonMisesPeak ?? reference.vonMises;
  const yieldLoadFactor = positiveMin(computeSafetyFactor(model, peakStress));
  return {
    analysisType: "linear_buckling",
    summary: {
      analysisType: "linear_buckling",
      requestedModeCount: diagnostics.requestedModeCount,
      convergedModeCount: modes.length,
      modes: modes.map(({ modeIndex, loadFactor, scaledResidual }) => ({ modeIndex, loadFactor, scaledResidual, fieldId: `mode-${modeIndex}-shape` })),
      reference: {
        maxStress: maxAbs(peakStress) * stressToMpaScale(model),
        maxStressUnits: "MPa",
        maxDisplacement: maxNodeVectorNorm(reference.displacement) * lengthToMmScale(model),
        maxDisplacementUnits: "mm",
        ...(yieldLoadFactor !== undefined ? { yieldLoadFactor } : {})
      },
      ...(diagnostics.warning ? { warning: diagnostics.warning } : {}),
      provenance
    },
    fields: modes.map((mode) => modeShapeField(surfaceMesh, mode, { loadFactor: mode.loadFactor }, "normalized_buckling_eigenvector")),
    surfaceMesh,
    ...modesVolume(model, modes),
    diagnostics: [{ id: "buckling-solve-diagnostics", ...diagnostics }],
    provenance,
    artifacts: { rawUnits: model.coordinateSystem.solverUnits }
  };
}

function modeShapeField(
  surfaceMesh: SolverSurfaceMesh,
  { modeIndex, shape, scaledResidual }: { modeIndex: number; shape: Float64Array; scaledResidual: number },
  eigenvalue: Pick<CoreResultField, "frequencyHz" | "eigenvalue" | "loadFactor">,
  visualizationSource: string
): CoreResultField {
  return createCoreResultField({
    id: `mode-${modeIndex}-shape`,
    type: "mode_shape",
    location: "node",
    values: surfaceVectorMagnitudes(surfaceMesh, shape, 1),
    vectors: surfaceNodeVectors(surfaceMesh, shape, 1),
    units: "normalized",
    surfaceMeshRef: surfaceMesh.id,
    modeIndex,
    ...eigenvalue,
    scaledResidual,
    visualizationSource
  });
}

function computeSafetyFactor(model: NormalizedOpenFEAModel, vonMises: Float64Array): Float64Array {
  const values = new Float64Array(vonMises.length);
  let element = 0;
  for (const block of model.elementBlocks) {
    const yieldStrength = model.materials[block.materialIndex]?.yieldStrength ?? 0;
    const elementNodeCount = block.type === "Tet10" ? 10 : 4;
    const elementCount = Math.floor(block.connectivity.length / elementNodeCount);
    for (let index = 0; index < elementCount; index += 1) {
      values[element] = yieldStrength > 0 && vonMises[element] > 0 ? yieldStrength / vonMises[element] : 0;
      element += 1;
    }
  }
  return values;
}

function hasYieldStrength(model: NormalizedOpenFEAModel): boolean {
  return model.materials.some((material) => (material.yieldStrength ?? 0) > 0);
}

/** Yield strength of each listed material, or 0 where it has none. */
function yieldStrengths(model: NormalizedOpenFEAModel, materialIndices: number[]): Float64Array {
  return Float64Array.from(materialIndices, (material) => model.materials[material].yieldStrength ?? 0);
}

// Display clamp for the node-located safety-factor contour fields, matching the web
// viewer's derived-field convention (clampSafetyFactor in the OpenFEA web app): the
// viewer's palette is linear and anchored at field.min, so an unstressed node must map
// to the CAP (safest), never to 0 (which would render as the most critical color and
// squash the real safety-factor range).
export const SAFETY_FACTOR_DISPLAY_CAP = 10000;
export const SAFETY_FACTOR_DISPLAY_FLOOR = 0.01;

// Nodal safety factor for contour rendering: yield strength of the node's material over
// the SAME recovered/smoothed nodal von Mises used for the stress-surface field, so the
// two contours stay consistent. Nodes where the ratio is undefined or unbounded — zero
// recovered stress (e.g. an unloaded/disconnected body, or frame 0 of a ramp load) or no
// recovered yield limit — clamp to SAFETY_FACTOR_DISPLAY_CAP, i.e. render as SAFEST.
// This intentionally differs from the element-field convention (0 = undefined): the
// element field feeds the positive-min summary, while this field feeds a linear
// min-anchored color palette where 0 reads as the most critical value.
// Exported for tests.
export function nodalSafetyFactorValues(nodalYield: Float64Array, nodalVonMises: Float64Array): Float64Array {
  const values = new Float64Array(nodalVonMises.length);
  for (let node = 0; node < values.length; node += 1) {
    const yieldStrength = nodalYield[node];
    const vonMises = nodalVonMises[node];
    if (!(yieldStrength > 0) || !(vonMises > 0)) {
      values[node] = SAFETY_FACTOR_DISPLAY_CAP;
      continue;
    }
    const ratio = yieldStrength / vonMises;
    values[node] = Math.min(SAFETY_FACTOR_DISPLAY_CAP, Math.max(SAFETY_FACTOR_DISPLAY_FLOOR, ratio));
  }
  return values;
}

function coreProvenance(
  model: NormalizedOpenFEAModel,
  solver: CoreSolveProvenance["solver"]
): CoreSolveProvenance {
  const meshSource = model.meshProvenance?.meshSource;
  return {
    kind: "opencae_core_fea",
    solver,
    resultSource: "computed",
    meshSource:
      meshSource === "structured_block_core"
        ? "structured_block_core"
        : "actual_volume_mesh",
    units: "mm-N-s-MPa",
    coreVersion: OPENFEA_CORE_VERSION,
    solverCpuVersion: SOLVER_CPU_VERSION
  };
}

function peakDisplacementTime(result: DynamicTet4CpuResult): number {
  let peak = -1;
  let time = 0;
  for (const frame of result.frames) {
    const value = maxNodeVectorNorm(frame.displacement.values);
    if (value > peak) {
      peak = value;
      time = frame.timeSeconds;
    }
  }
  return time;
}

/**
 * Locate the reported static peaks on the solver surface mesh. The stress peak is the
 * element carrying the unaveraged peak von Mises, at the node where that sample sits
 * (any node of an element whose field is constant). A peak that only lies inside the
 * body gets no location rather than a guessed one.
 */
export function staticPeakSurfaceLocations(
  model: NormalizedOpenFEAModel,
  surfaceMesh: SolverSurfaceMesh,
  result: Pick<StaticLinearTet4CpuResult, "displacement" | "vonMises" | "vonMisesPeak" | "vonMisesPeakNode">,
  surfaceMaterials?: number[]
): CoreResultPeakLocations {
  const surfaceIndicesByVolumeNode = new Map<number, number[]>();
  surfaceMesh.nodeMap.forEach((volumeNode, surfaceIndex) => {
    const indices = surfaceIndicesByVolumeNode.get(volumeNode);
    if (indices) indices.push(surfaceIndex);
    else surfaceIndicesByVolumeNode.set(volumeNode, [surfaceIndex]);
  });
  const locations: CoreResultPeakLocations = {};

  const elementPeaks = result.vonMisesPeak ?? result.vonMises;
  const peakStress = maxAbs(elementPeaks);
  if (peakStress > 0) {
    const elementNodes = elementNodeLookup(model);
    for (let element = 0; element < elementPeaks.length && !locations.stress; element += 1) {
      if (Math.abs(elementPeaks[element]!) !== peakStress) continue;
      const entry = elementNodes(element);
      if (!entry) continue;
      const peakNode = result.vonMisesPeak ? result.vonMisesPeakNode?.[element] ?? -1 : -1;
      // Tet4 stress is constant per element, and a centroid-governed peak (-1) means the
      // node samples did not exceed it: either way every node of the element carries it.
      const candidates = entry.type === "Tet4" || peakNode < 0 ? entry.nodes : [peakNode];
      for (const node of candidates) {
        const surfaceIndices = surfaceIndicesByVolumeNode.get(node);
        if (!surfaceIndices) continue;
        // At a material interface, mark the side whose material carries the peak.
        const surfaceNodeIndex = surfaceIndices.find((index) => surfaceMaterials?.[index] === entry.materialIndex) ?? surfaceIndices[0]!;
        locations.stress = { surfaceMeshId: surfaceMesh.id, surfaceNodeIndex, elementIndex: element };
        break;
      }
    }
  }

  const peakDisplacement = maxNodeVectorNorm(result.displacement);
  if (peakDisplacement > 0) {
    for (let node = 0; node < result.displacement.length / 3; node += 1) {
      const magnitude = Math.hypot(result.displacement[node * 3]!, result.displacement[node * 3 + 1]!, result.displacement[node * 3 + 2]!);
      if (magnitude !== peakDisplacement) continue;
      const surfaceNodeIndex = surfaceIndicesByVolumeNode.get(node)?.[0];
      if (surfaceNodeIndex === undefined) continue;
      locations.displacement = { surfaceMeshId: surfaceMesh.id, surfaceNodeIndex };
      break;
    }
  }
  return locations;
}

function peakLocationsEntry(locations: CoreResultPeakLocations): { peakLocations?: CoreResultPeakLocations } {
  return locations.stress || locations.displacement ? { peakLocations: locations } : {};
}

function elementNodeLookup(model: NormalizedOpenFEAModel): (element: number) => { type: "Tet4" | "Tet10"; materialIndex: number; nodes: number[] } | undefined {
  const blocks: { start: number; count: number; nodeCount: number; type: "Tet4" | "Tet10"; materialIndex: number; connectivity: ArrayLike<number> }[] = [];
  let start = 0;
  for (const block of model.elementBlocks) {
    const nodeCount = nodesPerElement(block.type);
    const count = Math.floor(block.connectivity.length / nodeCount);
    blocks.push({ start, count, nodeCount, type: block.type, materialIndex: block.materialIndex, connectivity: block.connectivity });
    start += count;
  }
  return (element) => {
    const block = blocks.find((candidate) => element >= candidate.start && element < candidate.start + candidate.count);
    if (!block) return undefined;
    const offset = (element - block.start) * block.nodeCount;
    return { type: block.type, materialIndex: block.materialIndex, nodes: Array.from({ length: block.nodeCount }, (_, local) => block.connectivity[offset + local]!) };
  };
}

function maxNodeVectorNorm(values: Float64Array): number {
  let max = 0;
  for (let node = 0; node < values.length / 3; node += 1) {
    max = Math.max(max, Math.hypot(values[node * 3], values[node * 3 + 1], values[node * 3 + 2]));
  }
  return max;
}

function scaleValues(values: ArrayLike<number>, scale: number): number[] {
  return Array.from(values, (value) => value * scale);
}

function surfaceVectorMagnitudes(surfaceMesh: SolverSurfaceMesh, vector: Float64Array, scale: number): number[] {
  return surfaceMesh.nodeMap.map((volumeNode, surfaceNode) => {
    const [x, y, z] = vectorComponentsForVolumeNode(vector, volumeNode, surfaceNode, "vector");
    return Math.hypot(x, y, z) * scale;
  });
}

function surfaceNodeVectors(
  surfaceMesh: SolverSurfaceMesh,
  vector: Float64Array,
  scale: number
): [number, number, number][] {
  return surfaceMesh.nodeMap.map((volumeNode, surfaceNode) => {
    const [x, y, z] = vectorComponentsForVolumeNode(vector, volumeNode, surfaceNode, "vector");
    return [
      x * scale,
      y * scale,
      z * scale
    ];
  });
}

function vectorComponentsForVolumeNode(
  vector: Float64Array,
  volumeNode: number,
  surfaceNode: number,
  fieldName: string
): [number, number, number] {
  if (!Number.isInteger(volumeNode) || volumeNode < 0) {
    throw new Error(`Surface ${fieldName} field references invalid volume node ${volumeNode} for surface node ${surfaceNode}.`);
  }
  const offset = volumeNode * 3;
  if (offset + 2 >= vector.length) {
    throw new Error(`Surface ${fieldName} field cannot read volume node ${volumeNode} for surface node ${surfaceNode}.`);
  }
  const components: [number, number, number] = [vector[offset], vector[offset + 1], vector[offset + 2]];
  if (!components.every(Number.isFinite)) {
    throw new Error(`Surface ${fieldName} field read non-finite vector components for volume node ${volumeNode}.`);
  }
  return components;
}

function assertValidSurfaceVolumeNode(surfaceMesh: SolverSurfaceMesh, volumeNode: number, surfaceNode: number): void {
  const volumeNodeCount = surfaceMesh.volumeNodeCount;
  if (
    !Number.isInteger(volumeNode) ||
    volumeNode < 0 ||
    (volumeNodeCount !== undefined && volumeNode >= volumeNodeCount)
  ) {
    throw new Error(`Surface field references invalid volume node ${volumeNode} for surface node ${surfaceNode}.`);
  }
}

type NodeSelectionSummary = {
  count: number;
  centroid: [number, number, number];
};

type StressBeamAxisBin = {
  bin: number;
  axisCenter: number;
  meanStressMpa: number;
  maxStressMpa: number;
  nodeCount: number;
};

function stressVisualizationDiagnostic(
  model: NormalizedOpenFEAModel,
  surfaceMesh: SolverSurfaceMesh,
  stressField: CoreResultField,
  displacementField: CoreResultField,
  reactionForce: Float64Array | undefined,
  engineeringStressMaxMpa: number
): {
  id: "stress-visualization";
  engineeringStressMaxMpa: number;
  plotStressMinMpa: number;
  plotStressMaxMpa: number;
  stressFieldLocation: CoreResultField["location"];
  surfaceMeshRef: string | undefined;
  visualizationSource: string | undefined;
  stressRecoveryMethod: "volume_weighted_nodal_recovery" | "volume_weighted_nodal_recovery_laplacian_smoothed";
  surfaceNodeCount: number;
  surfaceTriangleCount: number;
  stressFieldValueCount: number;
  displacementFieldValueCount: number;
  fieldSurfaceAlignment: "ok" | "invalid";
  fixedNodeCount: number;
  loadNodeCount: number;
  appliedLoadVector: [number, number, number];
  reactionVector: [number, number, number];
  fixedCentroid: [number, number, number];
  loadCentroid: [number, number, number];
  effectiveLeverArmMm: number;
  stressByBeamAxisBin: StressBeamAxisBin[];
  warnings: string[];
} {
  const activeStep = firstStructuralStep(model);
  const fixedSelection = nodeSelectionForBoundaryConditions(model, activeStep?.boundaryConditions ?? []);
  const loadSelection = nodeSelectionForLoads(model, activeStep?.loads ?? []);
  const stressByBeamAxisBin = stressBinsByBeamAxis(model, surfaceMesh, stressField.values, 20);
  const warnings = stressVisualizationWarnings(model, stressByBeamAxisBin, fixedSelection, loadSelection);
  const alignment = validateProductionSurfaceFieldInvariant(
    {
      surfaceMesh,
      fields: [stressField, displacementField]
    },
    {
      stressFieldId: stressField.id,
      displacementFieldId: displacementField.id
    }
  ).ok
    ? "ok"
    : "invalid";
  const plotStressExtent = finiteExtrema(stressField.values) ?? { min: 0, max: 0 };
  return {
    id: "stress-visualization",
    engineeringStressMaxMpa,
    plotStressMinMpa: plotStressExtent.min,
    plotStressMaxMpa: plotStressExtent.max,
    stressFieldLocation: stressField.location,
    surfaceMeshRef: stressField.surfaceMeshRef,
    visualizationSource: stressField.visualizationSource,
    stressRecoveryMethod:
      stressField.visualizationSource === "volume_weighted_nodal_recovery_laplacian_smoothed"
        ? "volume_weighted_nodal_recovery_laplacian_smoothed"
        : "volume_weighted_nodal_recovery",
    surfaceNodeCount: surfaceMesh.nodes.length,
    surfaceTriangleCount: surfaceMesh.triangles.length,
    stressFieldValueCount: stressField.values.length,
    displacementFieldValueCount: displacementField.values.length,
    fieldSurfaceAlignment: alignment,
    fixedNodeCount: fixedSelection.count,
    loadNodeCount: loadSelection.count,
    appliedLoadVector: activeStep ? appliedLoadVectorForStep(model, activeStep.loads) : [0, 0, 0],
    reactionVector: vectorSum(reactionForce),
    fixedCentroid: fixedSelection.centroid,
    loadCentroid: loadSelection.centroid,
    effectiveLeverArmMm: distance(fixedSelection.centroid, loadSelection.centroid) * lengthToMmScale(model),
    stressByBeamAxisBin,
    warnings
  };
}

function coreSolveDiagnostics(
  model: NormalizedOpenFEAModel,
  provenance: CoreSolveProvenance,
  surfaceMesh: SolverSurfaceMesh,
  stressDiagnostic: ReturnType<typeof stressVisualizationDiagnostic>,
  reactionForce: Float64Array | undefined,
  rawMaxStress: number,
  rawMaxDisplacement: number
): CoreSolveDiagnostics {
  const reactionVector = vectorSum(reactionForce);
  const displayMaxStressMpa = rawMaxStress * stressToMpaScale(model);
  const displayMaxDisplacementMm = rawMaxDisplacement * lengthToMmScale(model);
  return {
    id: "core-solve-diagnostics",
    coreModelSchemaVersion: model.schemaVersion,
    coreVersion: provenance.coreVersion,
    solverCpuVersion: provenance.solverCpuVersion,
    solverMethod: provenance.solver,
    meshSource: provenance.meshSource,
    nodeCount: model.counts.nodes,
    elementCount: model.counts.elements,
    surfaceNodeCount: surfaceMesh.nodes.length,
    surfaceTriangleCount: surfaceMesh.triangles.length,
    connectedComponentCount: connectedComponents({
      elementBlocks: model.elementBlocks.map((block) => ({
        name: block.name,
        type: block.type,
        material: block.material,
        connectivity: Array.from(block.connectivity)
      }))
    }).componentCount,
    fixedNodeCount: stressDiagnostic.fixedNodeCount,
    loadNodeCount: stressDiagnostic.loadNodeCount,
    fixedCentroid: stressDiagnostic.fixedCentroid,
    loadCentroid: stressDiagnostic.loadCentroid,
    effectiveLeverArmMm: stressDiagnostic.effectiveLeverArmMm,
    totalLoadVectorN: stressDiagnostic.appliedLoadVector,
    reactionVectorN: reactionVector,
    reactionMagnitudeN: Math.hypot(reactionVector[0], reactionVector[1], reactionVector[2]),
    rawMaxStressPa: rawMaxStress * stressToPaScale(model),
    displayMaxStressMpa,
    rawMaxDisplacementM: rawMaxDisplacement * lengthToMScale(model),
    displayMaxDisplacementMm,
    engineeringStressMaxMpa: displayMaxStressMpa,
    plotStressMinMpa: stressDiagnostic.plotStressMinMpa,
    plotStressMaxMpa: stressDiagnostic.plotStressMaxMpa,
    stressRecoveryMethod: stressDiagnostic.stressRecoveryMethod,
    fieldSurfaceAlignment: stressDiagnostic.fieldSurfaceAlignment,
    stressFieldValueCount: stressDiagnostic.stressFieldValueCount,
    displacementFieldValueCount: stressDiagnostic.displacementFieldValueCount,
    warnings: stressDiagnostic.warnings,
    stressByBeamAxisBin: stressDiagnostic.stressByBeamAxisBin
  };
}

function firstStructuralStep(model: NormalizedOpenFEAModel): { boundaryConditions: string[]; loads: string[] } | undefined {
  return model.steps.find((step) => step.type === "staticLinear" || step.type === "dynamicLinear");
}

function nodeSelectionForBoundaryConditions(model: NormalizedOpenFEAModel, boundaryConditionNames: string[]): NodeSelectionSummary {
  const active = new Set(boundaryConditionNames);
  const nodeIds = new Set<number>();
  const facetById = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  const surfaceSetByName = new Map(model.surfaceSets.map((set) => [set.name, set]));
  for (const boundaryCondition of model.boundaryConditions) {
    if (active.has(boundaryCondition.name) && isFixedBoundaryCondition(boundaryCondition)) {
      if ("surfaceSet" in boundaryCondition && boundaryCondition.surfaceSet) {
        const surfaceSet = surfaceSetByName.get(boundaryCondition.surfaceSet);
        for (const facetId of surfaceSet?.facets ?? []) {
          for (const node of facetById.get(facetId)?.nodes ?? []) nodeIds.add(node);
        }
      } else if ("nodeSet" in boundaryCondition && boundaryCondition.nodeSet) {
        addNodeSetNodes(model, boundaryCondition.nodeSet, nodeIds);
      }
    }
  }
  return nodeSelectionSummary(model, nodeIds);
}

function nodeSelectionForLoads(model: NormalizedOpenFEAModel, loadNames: string[]): NodeSelectionSummary {
  const active = new Set(loadNames);
  const nodeIds = new Set<number>();
  for (const load of model.loads) {
    if (!active.has(load.name)) continue;
    addLoadNodes(model, load, nodeIds);
  }
  return nodeSelectionSummary(model, nodeIds);
}

function addLoadNodes(model: NormalizedOpenFEAModel, load: LoadJson, nodeIds: Set<number>): void {
  if (load.type === "nodalForce") {
    addNodeSetNodes(model, load.nodeSet, nodeIds);
    return;
  }
  if (load.type === "surfaceForce" || load.type === "pressure" || load.type === "surfaceTraction" || load.type === "remoteForce" || load.type === "bearingLoad") {
    addSurfaceSetNodes(model, load.surfaceSet, nodeIds);
    return;
  }
  if (load.type === "equivalentBoltPreload") {
    addSurfaceSetNodes(model, load.surfaceSetA, nodeIds);
    addSurfaceSetNodes(model, load.surfaceSetB, nodeIds);
    return;
  }
  if (load.type === "bodyForceDensity") {
    const selected = new Set(model.elementSets.find((set) => set.name === load.elementSet)?.elements ?? []);
    let globalElement = 0;
    for (const block of model.elementBlocks) {
      const count = nodesPerElement(block.type);
      for (let offset = 0; offset + count <= block.connectivity.length; offset += count, globalElement += 1) {
        if (!selected.has(globalElement)) continue;
        for (let local = 0; local < count; local += 1) nodeIds.add(block.connectivity[offset + local]!);
      }
    }
    return;
  }
  if (load.type === "bodyGravity") {
    for (let node = 0; node < model.counts.nodes; node += 1) nodeIds.add(node);
  }
}

function addSurfaceSetNodes(model: NormalizedOpenFEAModel, surfaceSetName: string, nodeIds: Set<number>): void {
  const surfaceSet = model.surfaceSets.find((set) => set.name === surfaceSetName);
  if (!surfaceSet) return;
  const facetById = new Map(model.surfaceFacets.map((facet) => [facet.id, facet]));
  for (const facetId of surfaceSet.facets) {
    const facet = facetById.get(facetId);
    if (!facet) continue;
    for (const node of facet.nodes) nodeIds.add(node);
  }
}

function addNodeSetNodes(model: NormalizedOpenFEAModel, nodeSetName: string, nodeIds: Set<number>): void {
  const nodeSet = model.nodeSets.find((candidate) => candidate.name === nodeSetName);
  if (!nodeSet) return;
  for (const node of nodeSet.nodes) nodeIds.add(node);
}

function nodeSelectionSummary(model: NormalizedOpenFEAModel, nodeIds: Set<number>): NodeSelectionSummary {
  if (nodeIds.size === 0) {
    return { count: 0, centroid: [0, 0, 0] };
  }
  let x = 0;
  let y = 0;
  let z = 0;
  for (const node of nodeIds) {
    x += modelCoordinateAt(model, node, 0);
    y += modelCoordinateAt(model, node, 1);
    z += modelCoordinateAt(model, node, 2);
  }
  return { count: nodeIds.size, centroid: [x / nodeIds.size, y / nodeIds.size, z / nodeIds.size] };
}

function isFixedBoundaryCondition(boundaryCondition: BoundaryConditionJson): boolean {
  return boundaryCondition.type === "fixed";
}

function appliedLoadVectorForStep(model: NormalizedOpenFEAModel, loadNames: string[]): [number, number, number] {
  return assembleNodalLoadVectorWithDiagnostics(model, loadNames).diagnostics.totalAppliedForce;
}

function stressBinsByBeamAxis(
  model: NormalizedOpenFEAModel,
  surfaceMesh: SolverSurfaceMesh,
  values: number[],
  binCount: number
): StressBeamAxisBin[] {
  const bounds = modelBounds(model);
  const axis = dominantBoundsAxis(bounds);
  const min = bounds.min[axis];
  const max = bounds.max[axis];
  const span = max - min;
  const count = Math.max(1, Math.floor(binCount));
  const bins = Array.from({ length: count }, (_value, bin) => ({
    bin,
    axisCenter: span > 0 ? min + ((bin + 0.5) / count) * span : min,
    sum: 0,
    maxStressMpa: Number.NEGATIVE_INFINITY,
    nodeCount: 0
  }));

  for (let index = 0; index < surfaceMesh.nodes.length; index += 1) {
    const node = surfaceMesh.nodes[index];
    const value = values[index];
    if (!node || !Number.isFinite(value)) continue;
    const station = span > 0 ? (node[axis] - min) / span : 0;
    const bin = Math.max(0, Math.min(count - 1, Math.floor(station * count)));
    const target = bins[bin];
    target.sum += value;
    target.maxStressMpa = Math.max(target.maxStressMpa, value);
    target.nodeCount += 1;
  }

  return bins.map((bin) => ({
    bin: bin.bin,
    axisCenter: bin.axisCenter,
    meanStressMpa: bin.nodeCount > 0 ? bin.sum / bin.nodeCount : 0,
    maxStressMpa: bin.nodeCount > 0 ? bin.maxStressMpa : 0,
    nodeCount: bin.nodeCount
  }));
}

function stressVisualizationWarnings(
  model: NormalizedOpenFEAModel,
  bins: StressBeamAxisBin[],
  fixedSelection: NodeSelectionSummary,
  loadSelection: NodeSelectionSummary
): string[] {
  const warnings: string[] = [];
  if (hasAbruptStressDiscontinuity(bins)) {
    warnings.push("Stress field has abrupt spatial discontinuity; verify surface node mapping, load/support mapping, or stress recovery.");
  }
  if (loadSupportMappingLooksSuspicious(model, fixedSelection, loadSelection)) {
    warnings.push("Load/support mapping does not match expected end-face selection.");
  }
  return warnings;
}

export function hasAbruptStressDiscontinuity(bins: StressBeamAxisBin[]): boolean {
  const populated = bins.filter((bin) => bin.nodeCount > 0);
  if (populated.length < 6) return false;
  const means = populated.map((bin) => bin.meanStressMpa);
  const min = Math.min(...means);
  const max = Math.max(...means);
  const range = max - min;
  if (!Number.isFinite(range) || range <= 1e-9) return false;
  let largestJump = 0;
  let largestJumpIndex = -1;
  const jumps: number[] = [];
  for (let index = 1; index < means.length; index += 1) {
    const jump = Math.abs(means[index] - means[index - 1]);
    jumps.push(jump);
    if (jump > largestJump) {
      largestJump = jump;
      largestJumpIndex = index;
    }
  }
  if (largestJump / range < 0.7 || largestJumpIndex <= 0) return false;
  const sortedJumps = [...jumps].sort((left, right) => right - left);
  const secondLargestJump = sortedJumps[1] ?? 0;
  const left = means.slice(0, largestJumpIndex);
  const right = means.slice(largestJumpIndex);
  if (left.length < 2 || right.length < 2) return false;
  const leftSpread = Math.max(...left) - Math.min(...left);
  const rightSpread = Math.max(...right) - Math.min(...right);
  const mostlyFlatZones = leftSpread <= range * 0.25 && rightSpread <= range * 0.25;
  const dominantSingleJump = secondLargestJump <= largestJump * 0.35;
  return mostlyFlatZones || dominantSingleJump;
}

function loadSupportMappingLooksSuspicious(
  model: NormalizedOpenFEAModel,
  fixedSelection: NodeSelectionSummary,
  loadSelection: NodeSelectionSummary
): boolean {
  if (fixedSelection.count === 0 || loadSelection.count === 0) return false;
  const bounds = modelBounds(model);
  const axis = dominantBoundsAxis(bounds);
  const min = bounds.min[axis];
  const max = bounds.max[axis];
  const span = max - min;
  if (!Number.isFinite(span) || span <= 1e-12) return false;
  const fixedStation = fixedSelection.centroid[axis];
  const loadStation = loadSelection.centroid[axis];
  if (Math.abs(loadStation - fixedStation) < span * 0.4) return true;
  const fixedEndDistance = Math.min(Math.abs(fixedStation - min), Math.abs(fixedStation - max));
  const loadEndDistance = Math.min(Math.abs(loadStation - min), Math.abs(loadStation - max));
  return fixedEndDistance > span * 0.25 || loadEndDistance > span * 0.25;
}

function modelBounds(model: NormalizedOpenFEAModel): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const max: [number, number, number] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (let node = 0; node < model.counts.nodes; node += 1) {
    for (const axis of [0, 1, 2] as const) {
      const coordinate = modelCoordinateAt(model, node, axis);
      min[axis] = Math.min(min[axis], coordinate);
      max[axis] = Math.max(max[axis], coordinate);
    }
  }
  return { min, max };
}

function dominantBoundsAxis(bounds: { min: [number, number, number]; max: [number, number, number] }): 0 | 1 | 2 {
  const spans: [number, number, number] = [
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2]
  ];
  return spans[0] >= spans[1] && spans[0] >= spans[2] ? 0 : spans[1] >= spans[2] ? 1 : 2;
}

function modelCoordinateAt(model: NormalizedOpenFEAModel, node: number, axis: 0 | 1 | 2): number {
  const value = model.nodes.coordinates[node * 3 + axis];
  if (!Number.isFinite(value)) {
    throw new Error(`Model node ${node} has non-finite coordinate ${axis}.`);
  }
  return value;
}

function distance(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function maxAbs(values: Float64Array): number {
  let max = 0;
  for (const value of values) max = Math.max(max, Math.abs(value));
  return max;
}

function vectorSumMagnitude(values: Float64Array | undefined): number {
  const sum = vectorSum(values);
  return Math.hypot(sum[0], sum[1], sum[2]);
}

function vectorSum(values: Float64Array | undefined): [number, number, number] {
  if (!values) return [0, 0, 0];
  let x = 0;
  let y = 0;
  let z = 0;
  for (let index = 0; index < values.length; index += 3) {
    x += values[index];
    y += values[index + 1];
    z += values[index + 2];
  }
  return [x, y, z];
}

function positiveMin(values: Float64Array): number | undefined {
  let min = Number.POSITIVE_INFINITY;
  for (const value of values) {
    if (value > 0 && Number.isFinite(value)) min = Math.min(min, value);
  }
  return Number.isFinite(min) ? min : undefined;
}
