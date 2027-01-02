// Studies of files with several bodies, in every way the app can join them, and
// of parts with sizes on faces, with what they come to on fine meshes by Gmsh.
// Every file with several bodies among the fixtures is here.
import type { MeshLocalSize, Study } from "@openfea/schema";
import * as fixtures from "../../../../libs/openfea-mesh-intake/src/stepFixtures";
import { fixed, fixturePart, force, stepPart, studyOf, symmetry, type Part, type Setup, type Vec3 } from "../freeMotion.testSupport";
import { meshLocalSizeForFace } from "../meshLocalSizing";
import type { Place } from "./twoMeshers";

/** The middle of a face, and the body it is on where two have one there. */
type Spot = readonly [x: number, y: number, z: number, body?: number];

type How = {
  fixed: Spot;
  /** Held across its own plane only. */
  rollers?: Spot[];
  /** Held along these axes. */
  guided?: { on: Spot; along: string[] };
  load: { on: Spot; along: Vec3; newtons: number } | { carried: Spot; kg: number };
  joined?: Array<{ type: "tie" | "contact" | "fuse"; faces: [Spot, Spot] }>;
  /** A material for each body. */
  materials?: string[];
  localSizes?: Array<{ on: Spot; mm: number }>;
};

export type BodyStudy = {
  name: string;
  /** Displacement in mm at `tip` and stress in MPa at `probe` on a fine mesh by Gmsh, of 16,000 to 35,000 nodes, or 130,000 with round walls and narrow laps. Missing where only Gmsh connects the bodies. */
  known?: { moved: Vec3; stress: number[] };
  /** How far both may be off, as a share, where the results depend on the mesh for good. */
  within?: number;
  part: () => Promise<Part>;
  how: How;
  /** Where the displacement is compared, and where the stress is, away from corners. */
  tip: Place;
  probe: Place;
};

const DOWN: Vec3 = [0, 0, -1];

export function faceAt({ registry }: Part, [x, y, z, body]: Spot): string {
  const faces = registry!.faces.filter(({ meshIndex }) => body === undefined || meshIndex === body);
  const away = ({ centroid }: (typeof faces)[number]) => Math.hypot(centroid[0] - x, centroid[1] - y, centroid[2] - z);
  const nearest = faces.reduce((left, right) => (away(right) < away(left) ? right : left));
  if (away(nearest) > 0.5) throw new Error(`No face is at ${x}, ${y}, ${z}.`);
  return nearest.faceId;
}

export function bodyStudy(part: Part, how: How): Study {
  const on = (spot: Spot) => faceAt(part, spot);
  const setup: Setup = {
    supports: [fixed(on(how.fixed)), ...(how.rollers ?? []).map((spot) => symmetry(on(spot))), ...(how.guided ? [fixed(on(how.guided.on), ...how.guided.along)] : [])],
    loads: ["carried" in how.load
      ? { on: on(how.load.carried), type: "gravity", parameters: { value: how.load.kg, units: "kg", direction: DOWN, payloadObject: { id: `step-object-${how.load.carried[3]! + 1}`, label: "Body", center: [0, 0, 0] } } }
      : force(on(how.load.on), how.load.along, how.load.newtons)],
    contacts: (how.joined ?? []).map(({ type, faces: [source, target] }) => ({ type, source: on(source), target: on(target) }))
  };
  const study = studyOf(part, setup);
  const localSizing: MeshLocalSize[] = (how.localSizes ?? []).map(({ on: spot, mm }, index) => meshLocalSizeForFace({ id: on(spot), label: `Face ${index + 1}` }, mm, part.registry!, `size-${index}`)!);
  return {
    ...study,
    ...(how.materials ? { materialAssignments: how.materials.map((materialId, body) => ({ ...study.materialAssignments[0]!, id: `material-${body}`, materialId, bodyId: `step-object-${body + 1}` })) } : {}),
    meshSettings: { ...study.meshSettings, ...(localSizing.length ? { localSizing } : {}) }
  } as Study;
}

const TWO = ["mat-steel", "mat-aluminum-6061"];
const stepOf = (make: () => Promise<string>, sizeMm: number) => async () => stepPart(await make(), sizeMm);

const tee = { part: stepOf(fixtures.generateTouchingTBarStep, 5), tip: { at: [158, 0, 10], across: 2 }, probe: { at: [60, 0, 10], across: 2 } } satisfies Partial<BodyStudy>;
const teeHeld = { fixed: [-10, 0, 5] as Spot, load: { on: [160, 0, 5] as Spot, along: DOWN, newtons: 200 } };
const TEE_WALL: [Spot, Spot] = [[0, 0, 5, 0], [0, 0, 5, 1]];

const bars = { part: stepOf(fixtures.generateSeriesBarsStep, 5), tip: { at: [98, 10, 20], across: 2 }, probe: { at: [30, 10, 20], across: 2 } } satisfies Partial<BodyStudy>;
const barsHeld = { fixed: [0, 10, 10] as Spot, load: { on: [100, 10, 10] as Spot, along: DOWN, newtons: 2000 } };
const BARS_WALL: [Spot, Spot] = [[60, 10, 10, 0], [60, 10, 10, 1]];

const strip = { part: stepOf(fixtures.generateStripOnPlateStep, 5), tip: { at: [50, 20, 20], across: 2 }, probe: { at: [25, 20, 10], across: 2 } } satisfies Partial<BodyStudy>;
const stripHeld = { fixed: [0, 20, 5] as Spot, load: { on: [50, 20, 20] as Spot, along: DOWN, newtons: 1000 } };
const STRIP_WALL: [Spot, Spot] = [[50, 20, 10, 0], [50, 20, 10, 1]];

const pin = (clearance: number) => ({ part: stepOf(() => fixtures.generatePinInBlockStep(clearance), 4), tip: { at: [20, 20, 30], across: 2 }, probe: { at: [6, 20, 20], across: 2 } } satisfies Partial<BodyStudy>);
const pinHeld = { fixed: [0, 20, 10] as Spot, load: { on: [20, 20, 30] as Spot, along: [1, 0, 0] as Vec3, newtons: 500 } };
const PIN_WALL: [Spot, Spot] = [[20, 20, 10, 0], [20, 20, 10, 1]];

const lap = (mm: number) => ({ part: stepOf(() => fixtures.generateLappedPlatesStep(mm), 4), tip: { at: [78 - mm, 20, 20], across: 2 }, probe: { at: [15, 20, 10], across: 2 } } satisfies Partial<BodyStudy>);
const lapHeld = (mm: number) => ({ fixed: [0, 20, 5] as Spot, load: { on: [80 - mm, 20, 15] as Spot, along: DOWN, newtons: 200 } });

const wedges = { part: stepOf(fixtures.generateDiagonalWedgesStep, 4), tip: { at: [38, 20, 10], across: 2 }, probe: { at: [15, 25, 10], across: 2 } } satisfies Partial<BodyStudy>;
const wedgesHeld = { fixed: [0, 20, 5] as Spot, load: { on: [40, 20, 5] as Spot, along: DOWN, newtons: 500 } };
const WEDGES_WALL: [Spot, Spot] = [[20, 20, 5, 0], [20, 20, 5, 1]];

const apart = { part: stepOf(fixtures.generateDisjointBarsStep, 3), tip: { at: [38, 10, 10], across: 2 }, probe: { at: [15, 10, 10], across: 2 } } satisfies Partial<BodyStudy>;

const roller = { part: stepOf(fixtures.generateRollerOnPlateStep, 4), tip: { at: [20, 30, 10], across: 2 }, probe: { at: [20, 8, 10], across: 2 } } satisfies Partial<BodyStudy>;

const overlapping = { part: stepOf(fixtures.generateOverlappingTBarStep, 5), tip: { at: [158, 0, 10], across: 2 }, probe: { at: [60, 0, 10], across: 2 } } satisfies Partial<BodyStudy>;

const row = { part: stepOf(fixtures.generateThreeBarsStep, 5), tip: { at: [88, 10, 20], across: 2 }, probe: { at: [20, 10, 20], across: 2 } } satisfies Partial<BodyStudy>;
const FIRST_TWO = { type: "fuse", faces: [[30, 10, 10, 0], [30, 10, 10, 1]] } satisfies NonNullable<How["joined"]>[number];

export const BODY_STUDIES: BodyStudy[] = [
  { name: "TouchingTBar, no connection", known: { moved: [0.04218, 0, -0.9215], stress: [60, 0, 0, 0, 0, 0] }, ...tee, how: teeHeld },
  { name: "TouchingTBar, fused", known: { moved: [0.04218, 0, -0.9215], stress: [60, 0, 0, 0, 0, 0] }, ...tee, how: { ...teeHeld, joined: [{ type: "fuse", faces: TEE_WALL }] } },
  { name: "TouchingTBar, tied", known: { moved: [0.04221, 0, -0.9225], stress: [60, 0, 0, 0, 0, 0] }, ...tee, how: { ...teeHeld, joined: [{ type: "tie", faces: TEE_WALL }] } },
  { name: "TouchingTBar, fused, finer at the wall of the bore", known: { moved: [0.04218, 0, -0.9216], stress: [59.99, 0, 0, 0, 0, 0] }, ...tee, how: { ...teeHeld, joined: [{ type: "fuse", faces: TEE_WALL }], localSizes: [{ on: [150, 0, 5], mm: 1.5 }] } },
  { name: "SeriesBars, steel and aluminum", known: { moved: [0.04894, 0, -0.2805], stress: [105, 0, 0, 0, 0, 0] }, ...bars, how: { ...barsHeld, materials: TWO } },
  { name: "SeriesBars, steel and aluminum, tied", known: { moved: [0.04895, 0, -0.2805], stress: [105, 0, 0, 0, 0, 0] }, ...bars, how: { ...barsHeld, materials: TWO, joined: [{ type: "tie", faces: BARS_WALL }] } },
  { name: "SeriesBars, in contact, pushed together", known: { moved: [-0.02411, 0, 0.0004121], stress: [-50.01, 0, 0, 0, 0, 0] }, ...bars, tip: { at: [98, 10, 20], across: 2 }, how: { ...barsHeld, load: { on: [100, 10, 10], along: [-1, 0, 0], newtons: 20_000 }, guided: { on: [100, 10, 10], along: ["y", "z"] }, joined: [{ type: "contact", faces: BARS_WALL }] } },
  { name: "StripOnPlate, no connection", known: { moved: [0.02718, 0, -0.06161], stress: [37.11, 4.519, 0, 0, 0, -0.2207] }, ...strip, how: stripHeld },
  { name: "StripOnPlate, tied", known: { moved: [0.02719, 0, -0.06161], stress: [37.13, 4.505, 0, 0, 0, -0.2143] }, ...strip, how: { ...stripHeld, joined: [{ type: "tie", faces: STRIP_WALL }] } },
  { name: "StripOnPlate, in contact", known: { moved: [0, 0, -0.06173], stress: [37.08, 4.21, 0, 0, 0, -0.2181] }, ...strip, how: { ...stripHeld, guided: { on: [50, 20, 20], along: ["x", "y"] }, joined: [{ type: "contact", faces: STRIP_WALL }] } },
  { name: "PinInBlock, no connection", known: { moved: [0.004796, 0, -0.0004313], stress: [4.593, 0.8831, 0, 0, 0, 0] }, ...pin(0), how: pinHeld },
  { name: "PinInBlock, tied", known: { moved: [0.004867, 0, -0.0004293], stress: [4.576, 0.884, 0, 0, 0, 0] }, ...pin(0), how: { ...pinHeld, joined: [{ type: "tie", faces: PIN_WALL }] } },
  { name: "PinInBlock, in contact", known: { moved: [0.002762, 0, 0], stress: [4.445, 0.2476, 0, 0, 0, 0.01266] }, ...pin(0), how: { ...pinHeld, guided: { on: [20, 20, 30], along: ["y", "z"] }, joined: [{ type: "contact", faces: PIN_WALL }] } },
  { name: "PinInBlock with a gap of 0.1 mm, tied", known: { moved: [0.005126, 0, -0.0004318], stress: [4.598, 0.8857, 0, 0, 0, 0] }, ...pin(0.1), how: { ...pinHeld, joined: [{ type: "tie", faces: PIN_WALL }] } },
  { name: "HeadedPin, no connection", known: { moved: [0.002288, 0, -0.000655], stress: [7.523, 1.374, 0, 0, 0, 0.01567] }, part: stepOf(fixtures.generateHeadedPinStep, 4), tip: { at: [20, 20, 25.4], across: 2 }, probe: { at: [5, 20, 20], across: 2 }, how: { fixed: [0, 20, 10], load: { on: [20, 20, 25.4], along: [1, 0, 0], newtons: 1000 } } },
  { name: "SteppedPin, no connection", known: { moved: [0.002851, 0, -0.006948], stress: [22.64, 3.838, 0, 0, 0, 0] }, part: stepOf(fixtures.generateSteppedPinStep, 4), tip: { at: [33, 20, 20], across: 2 }, probe: { at: [10, 20, 20], across: 2 }, how: { fixed: [0, 20, 10], load: { on: [40, 20, 10], along: DOWN, newtons: 2000 } } },
  { name: "LappedPlates, 20 mm, no connection", known: { moved: [0.005585, 0, -0.01763], stress: [13.6, 3.242, -0.0316, 0, 0, 0] }, ...lap(20), how: lapHeld(20) },
  { name: "LappedPlates, 20 mm, tied", known: { moved: [0.005597, 0, -0.01766], stress: [13.54, 3.224, 0, 0, 0, -0.02836] }, ...lap(20), how: { ...lapHeld(20), joined: [{ type: "tie", faces: [[20, 20, 10, 0], [40, 20, 10, 1]] }] } },
  { name: "LappedPlates, 5 mm, no connection", known: { moved: [0.01419, 0, -0.05373], stress: [18.04, 3.073, 0, 0, 0, 0] }, ...lap(5), how: lapHeld(5) },
  { name: "DiagonalWedges, no connection", known: { moved: [0.002889, 0, -0.0149], stress: [18.66, 3.001, 0, -0.2513, 0, -0.05918] }, ...wedges, how: wedgesHeld },
  { name: "DiagonalWedges, steel and aluminum", known: { moved: [0.005689, 0.0002549, -0.03189], stress: [13.63, 3.069, 0, -0.1513, 0, -0.06986] }, ...wedges, how: { ...wedgesHeld, materials: TWO } },
  { name: "DiagonalWedges, tied", known: { moved: [0.002889, 0, -0.01491], stress: [18.67, 3, 0, -0.2474, 0, -0.07181] }, ...wedges, how: { ...wedgesHeld, joined: [{ type: "tie", faces: WEDGES_WALL }] } },
  { name: "DisjointBars, the second carried by the first", known: { moved: [0.002314, 0, -0.01186], stress: [14.72, 0.5126, 0, 0, 0, 0] }, ...apart, how: { fixed: [0, 10, 5], load: { carried: [65, 10, 10, 1], kg: 20 } } },
  { name: "ThreeBars, two fused and one tied", known: { moved: [0.03025, 0, -0.1804], stress: [105.3, 0, 0, 0, 0, 0] }, ...row, how: { fixed: [0, 10, 10], load: { on: [90, 10, 10], along: DOWN, newtons: 2000 }, joined: [FIRST_TWO, { type: "tie", faces: [[60, 10, 10, 1], [60, 10, 10, 2]] }] } },
  { name: "ThreeBars, two fused and one in contact", known: { moved: [-0.02161, 0, 0.0004303], stress: [-49.97, 0.2808, 0, 0, 0, 0] }, ...row, how: { fixed: [0, 10, 10], load: { on: [90, 10, 10], along: [-1, 0, 0], newtons: 20_000 }, guided: { on: [90, 10, 10], along: ["y", "z"] }, joined: [FIRST_TWO, { type: "contact", faces: [[60, 10, 10, 1], [60, 10, 10, 2]] }] } },
  { name: "RollerOnPlate, tied along its line", within: 0.08, known: { moved: [0.000264, -2.695e-05, -0.0008082], stress: [0.9769, -0.07582, 0, -0.04349, -0.004346, -0.01272] }, ...roller, how: { fixed: [0, 20, 5], load: { on: [40, 20, 16], along: DOWN, newtons: 100 }, joined: [{ type: "tie", faces: [[20, 20, 10, 0], [20, 20, 16, 1]] }] } },
  { name: "RollerOnPlate, no connection", ...roller, how: { fixed: [0, 20, 5], load: { on: [40, 20, 5], along: DOWN, newtons: 100 } } },
  { name: "OverlappingTBar, no connection", known: { moved: [0.03944, 0, -0.8345], stress: [59.99, 0, 0, 0, 0, 0] }, ...overlapping, how: { fixed: [-10, 0, 5], load: { on: [160, 0, 5], along: DOWN, newtons: 200 } } },
  { name: "box-with-bore, finer at the bore", known: { moved: [0.00755, 0, -0.02976], stress: [32.6, 6.128, 0, 0, 0, 0] }, part: () => fixturePart("box-with-bore", 5), tip: { at: [58, 20, 20], across: 2 }, probe: { at: [12, 20, 20], across: 2 }, how: { fixed: [0, 20, 10], load: { on: [60, 20, 10], along: DOWN, newtons: 2000 }, localSizes: [{ on: [30, 20, 10], mm: 1.5 }] } },
  { name: "box-with-bore, finer at the held face and the top", known: { moved: [0.007548, 0, -0.02976], stress: [32.62, 6.116, 0, 0, 0, -0.0787] }, part: () => fixturePart("box-with-bore", 5), tip: { at: [58, 20, 20], across: 2 }, probe: { at: [12, 20, 20], across: 2 }, how: { fixed: [0, 20, 10], load: { on: [60, 20, 10], along: DOWN, newtons: 2000 }, localSizes: [{ on: [0, 20, 10], mm: 2 }, { on: [30, 20, 20], mm: 3 }] } }
];
