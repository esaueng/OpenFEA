import type { ElementType, SurfaceFacetJson, SurfaceSetJson } from "@openfea/core";

export type SourceSelectionMetadata = {
  sourceSelectionRef?: string;
  sourceFaceId?: string;
};

/**
 * Records an intentional reduction from quadratic to linear tetrahedra when
 * the quadratic node count would exceed the in-browser solver's DOF budget.
 * The mesh quality gate still applies to the retained Tet4 mesh.
 */
export type ElementOrderFallbackMetadata = {
  requested: 2;
  used: 1;
  reason: "browser_dof_limit";
  quadraticNodeCount: number;
};

export type CloudVolumeElement = {
  type: ElementType;
  connectivity: number[];
  material?: string;
  physicalName?: string;
};

export type CoreVolumeMeshArtifact = {
  nodes: {
    coordinates: number[];
  };
  elements: CloudVolumeElement[];
  surfaceFacets: SurfaceFacetJson[];
  surfaceSets: SurfaceSetJson[];
  coordinateSystem: {
    solverUnits: "m-N-s-Pa" | "mm-N-s-MPa";
    renderCoordinateSpace: "solver";
  };
  metadata: {
    source: "gmsh" | "structured_block" | "uploaded_mesh";
    nodeCount: number;
    elementCount: number;
    surfaceFacetCount: number;
    physicalGroups: Array<{
      dimension: 2 | 3;
      tag: number;
      name: string;
      entityCount: number;
    }>;
    connectedComponentCount: number;
    meshQuality: {
      minTetVolume: number;
      maxTetVolume: number;
      invertedElementCount: number;
      /** Min signed inverse condition number (gmsh minSICN); stamped by the wasm-session quality gate. */
      minSICN?: number;
      /** Quality-gate warnings (e.g. minSICN below the warn threshold). */
      warnings?: string[];
    };
    diagnostics: string[];
    /** Length unit of nodes.coordinates: "m" for m-N-s-Pa, "mm" for mm-N-s-MPa. */
    units: "m" | "mm";
  };
};
