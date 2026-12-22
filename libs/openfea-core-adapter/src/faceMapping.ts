// Maps the faces a study selects onto the solver mesh's boundary facets.
//
// A face is identified by its id only: every facet stamped with that
// `sourceFaceId`, plus the facets of a surface set named after it. There is no
// nearest-face or bounding-box fallback. A load on the wrong face looks exactly
// like a load on the right one in the results, so a face the mesh does not
// carry is an error that names the load or support and the face.
import type { OpenFEAModelJson, SurfaceSetJson } from "@openfea/core";
import type { Study } from "@openfea/schema";

export type SelectionMappingMode = "bySelection" | "byFace";
export type SelectionMappingRole = "fixed_support" | "load_surface";

/** How one selection reached the mesh. */
export type SelectionMappingDiagnostic = {
  selectionRef: string;
  role: SelectionMappingRole;
  mode: SelectionMappingMode;
  surfaceSet: string;
  matchedFacetCount: number;
};

/** A selected face has no facets on the solver mesh, so its load or support cannot be applied. */
export class UnmappedFaceError extends Error {
  constructor(readonly entryLabel: string, readonly faceLabel: string) {
    super(
      `${entryLabel}: the mesh has no surface for "${faceLabel}". Another body may cover the face, or the mesh may be older than the selection. ` +
      "Pick the face again, then generate the mesh."
    );
    this.name = "UnmappedFaceError";
  }
}

export type SurfaceSetResolver = {
  /**
   * One surface set holding every facet of every face the selections name.
   * `entryLabel` names the load, support or connection in errors.
   */
  resolve(entryLabel: string, role: SelectionMappingRole, selectionRefs: readonly string[]): SurfaceSetJson;
  /** Facet ids of the first face of the first selection. */
  primaryFacets(selectionRefs: readonly string[]): readonly number[];
  /** The mesh's own sets plus every resolved one. */
  surfaceSets: SurfaceSetJson[];
  mappings: SelectionMappingDiagnostic[];
};

type SelectedFace = { id: string; label: string };

export function createSurfaceSetResolver(
  model: Pick<OpenFEAModelJson, "surfaceFacets" | "surfaceSets">,
  study: Pick<Study, "namedSelections">
): SurfaceSetResolver {
  const facetsByFace = new Map<string, Set<number>>();
  const facetsBySelection = new Map<string, Set<number>>();
  for (const facet of model.surfaceFacets ?? []) {
    if (facet.sourceFaceId) collect(facetsByFace, facet.sourceFaceId, [facet.id]);
    if (facet.sourceSelectionRef) collect(facetsBySelection, facet.sourceSelectionRef, [facet.id]);
  }
  for (const set of model.surfaceSets ?? []) collect(facetsByFace, set.name, set.facets);

  const selectionById = new Map(study.namedSelections.map((selection) => [selection.id, selection]));
  const surfaceSets = [...(model.surfaceSets ?? [])];
  const mappings: SelectionMappingDiagnostic[] = [];

  const facesOf = (selectionRef: string): SelectedFace[] => {
    const selection = selectionById.get(selectionRef);
    // Direct-API models address a mesh surface by name, without a named selection.
    if (!selection) return [{ id: selectionRef, label: selectionRef }];
    return selection.geometryRefs
      .filter((ref) => ref.entityType === "face")
      .map((ref) => ({ id: ref.entityId, label: ref.label || ref.entityId }));
  };

  const facetsOf = (selectionRef: string, face: SelectedFace): { mode: SelectionMappingMode; facets: ReadonlySet<number> } | undefined => {
    const byFace = facetsByFace.get(face.id);
    if (byFace?.size) return { mode: "byFace", facets: byFace };
    // A facet's selection stamp dates from meshing. Once the study has a named
    // selection its faces decide, so a re-picked face never keeps old facets.
    const bySelection = selectionById.has(selectionRef) ? undefined : facetsBySelection.get(selectionRef);
    return bySelection?.size ? { mode: "bySelection", facets: bySelection } : undefined;
  };

  return {
    surfaceSets,
    mappings,
    resolve(entryLabel, role, selectionRefs) {
      if (!selectionRefs.length) throw new Error(`${entryLabel} has no face selected. Pick a face for it.`);
      const union = new Set<number>();
      let faceCount = 0;
      const resolved = selectionRefs.map((selectionRef) => {
        const faces = facesOf(selectionRef);
        if (!faces.length) throw new Error(`${entryLabel} has no face selected. Pick a face for it.`);
        faceCount += faces.length;
        const matched = new Set<number>();
        let mode: SelectionMappingMode = "byFace";
        for (const face of faces) {
          const match = facetsOf(selectionRef, face);
          if (!match) throw new UnmappedFaceError(entryLabel, face.label);
          mode = match.mode;
          for (const facet of match.facets) {
            matched.add(facet);
            union.add(facet);
          }
        }
        return { selectionRef, mode, matchedFacetCount: matched.size };
      });

      const name = selectionRefs.length === 1 && faceCount > 1 ? `${selectionRefs[0]!}:faces` : selectionRefs.join("+");
      const surfaceSet = { name, facets: [...union].sort((left, right) => left - right) };
      const existing = surfaceSets.findIndex((candidate) => candidate.name === name);
      if (existing >= 0) surfaceSets[existing] = surfaceSet;
      else surfaceSets.push(surfaceSet);
      for (const entry of resolved) mappings.push({ role, surfaceSet: name, ...entry });
      return surfaceSet;
    },
    primaryFacets(selectionRefs) {
      const selectionRef = selectionRefs[0];
      const face = selectionRef === undefined ? undefined : facesOf(selectionRef)[0];
      return face ? [...(facetsOf(selectionRef!, face)?.facets ?? [])] : [];
    }
  };
}

function collect(index: Map<string, Set<number>>, key: string, facets: Iterable<number>): void {
  let entry = index.get(key);
  if (!entry) index.set(key, entry = new Set());
  for (const facet of facets) entry.add(facet);
}
