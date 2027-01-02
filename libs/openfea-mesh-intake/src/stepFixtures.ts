// Deterministic STEP corpus generators (plan A-M3 stage 5), built with
// gmsh-wasm's OpenCASCADE kernel exactly like generateBoxWithBoreStep. Each
// function runs a fresh gmsh session (0.1.2 session bug: never reuse a module
// instance) and returns the STEP text; the checked-in fixtures under
// fixtures/ were produced by scripts/generate-step-corpus.mjs and these
// functions can regenerate them byte-for-byte-equivalent (OCC writes a
// timestamp header line, which is the only nondeterminism).
import { loadGmshWasm, type GmshApi } from "./wasmMesher";

/** 60x40x20 mm block with every edge filleted at 3 mm. */
export async function generateFilletedBlockStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const box = gmsh.model.occ.addBox(0, 0, 0, 60, 40, 20);
    gmsh.model.occ.synchronize();
    const curves = entityTags(gmsh, 1);
    gmsh.model.occ.fillet([box], curves, [3], true);
    gmsh.model.occ.synchronize();
  });
}

/** 100x60x8 mm plate with four 10 mm bores near the corners and one 16 mm center bore. */
export async function generateMultiHolePlateStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const plate = gmsh.model.occ.addBox(0, 0, 0, 100, 60, 8);
    const holes: number[] = [];
    for (const [x, y, diameter] of [
      [15, 15, 10],
      [85, 15, 10],
      [15, 45, 10],
      [85, 45, 10],
      [50, 30, 16]
    ] as const) {
      holes.push(gmsh.model.occ.addCylinder(x, y, -1, 0, 0, 10, diameter / 2));
    }
    gmsh.model.occ.cut([3, plate], holes.flatMap((hole) => [3, hole]));
    gmsh.model.occ.synchronize();
  });
}

/**
 * L-bracket with gusset, approximating the real bracket demo: 100x60x10 mm
 * base, 10x60x70 mm upright, and a triangular gusset wedge tying them
 * together, fused into one solid.
 */
export async function generateLBracketGussetStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const base = gmsh.model.occ.addBox(0, 0, 0, 100, 60, 10);
    const upright = gmsh.model.occ.addBox(0, 0, 0, 10, 60, 80);
    // addWedge(x, y, z, dx, dy, dz): right-angle wedge along its dx/dz faces;
    // place it against the upright, on top of the base, centered in depth.
    const gusset = gmsh.model.occ.addWedge(10, 22, 10, 45, 16, 45);
    gmsh.model.occ.fuse([3, base], [3, upright, 3, gusset]);
    gmsh.model.occ.synchronize();
  });
}

/**
 * Bent thin shell like a sheet-metal tablet stand: 93 mm wide L of two 3 mm
 * plates (60 mm deep base, 50 mm tall back) with a 12 mm fillet at the bend.
 * Regression geometry for curved Tet10 elevation inverting elements on thin
 * bent regions (minSICN -0.29 curved vs +0.31 straight at the 12 mm preset).
 */
export async function generateBentShellStandStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const base = gmsh.model.occ.addBox(0, 0, 0, 93, 60, 3);
    const back = gmsh.model.occ.addBox(0, 0, 0, 93, 3, 50);
    gmsh.model.occ.fuse([3, base], [3, back]);
    gmsh.model.occ.synchronize();
    // Fillet the concave joint edge (the long X-parallel edge at y=z=3).
    const joint = entityTags(gmsh, 1).filter((tag) => {
      const bounds = gmsh.model.getBoundingBox(1, tag);
      return bounds.xmax - bounds.xmin > 80 &&
        Math.abs(bounds.ymin - 3) < 0.5 && Math.abs(bounds.ymax - 3) < 0.5 &&
        Math.abs(bounds.zmin - 3) < 0.5 && Math.abs(bounds.zmax - 3) < 0.5;
    });
    if (joint.length) {
      gmsh.model.occ.fillet(entityTags(gmsh, 3), joint, [12], true);
      gmsh.model.occ.synchronize();
    }
  });
}

/**
 * Thin J-clip like a sheet-metal tablet stand: 93 mm wide, 2 mm walls — a
 * 60 mm base, 50 mm back, and a 22 mm front prong, with an 8 mm bend fillet.
 * Regression geometry for thin-wall sliver tets: at the 12 mm medium preset
 * its linear mesh scores minSICN ~0.02 (below the 0.05 floor) while 8 mm
 * scores ~0.25, driving the quality-refinement ladder.
 */
export async function generateThinClipStandStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const base = gmsh.model.occ.addBox(0, 0, 0, 93, 60, 2);
    const back = gmsh.model.occ.addBox(0, 0, 0, 93, 2, 50);
    const prong = gmsh.model.occ.addBox(0, 55, 0, 93, 2, 22);
    gmsh.model.occ.fuse([3, base], [3, back, 3, prong]);
    gmsh.model.occ.synchronize();
    const joint = entityTags(gmsh, 1).filter((tag) => {
      const bounds = gmsh.model.getBoundingBox(1, tag);
      const shortYZ = Math.abs(bounds.ymax - bounds.ymin) < 0.1 && Math.abs(bounds.zmax - bounds.zmin) < 0.1;
      return bounds.xmax - bounds.xmin > 80 && shortYZ && Math.abs(bounds.zmin - 2) < 0.5;
    });
    if (joint.length) {
      try {
        gmsh.model.occ.fillet(entityTags(gmsh, 3), joint.slice(0, 2), [8], true);
        gmsh.model.occ.synchronize();
      } catch {
        // Fillet is best effort; the unfilleted clip still exercises thin walls.
      }
    }
  });
}

/**
 * 1.5 mm sheet tablet stand: 93 mm wide base + 50.5 mm back + 22 mm prong
 * with a 6 mm slot gap and a 10 mm bend fillet — the thinnest, nastiest
 * shape class reported from production. Its linear mesh at the 12 mm medium
 * preset keeps a sliver tail (minSICN ~0.01, 2/776 elements below floor)
 * that only gmsh's Netgen optimizer reliably repairs (to ~0.11).
 */
export async function generateThinSheetStandStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const wall = 1.5;
    const base = gmsh.model.occ.addBox(0, 0, 0, 93, 60, wall);
    const back = gmsh.model.occ.addBox(0, 0, 0, 93, wall, 50.5);
    const prong = gmsh.model.occ.addBox(0, wall + 6, 0, 93, wall, 22);
    gmsh.model.occ.fuse([3, base], [3, back, 3, prong]);
    gmsh.model.occ.synchronize();
    const joint = entityTags(gmsh, 1).filter((tag) => {
      const bounds = gmsh.model.getBoundingBox(1, tag);
      const shortYZ = Math.abs(bounds.ymax - bounds.ymin) < 0.1 && Math.abs(bounds.zmax - bounds.zmin) < 0.1;
      return bounds.xmax - bounds.xmin > 80 && shortYZ && bounds.zmin < wall + 0.6 && bounds.ymin < wall + 0.6;
    });
    if (joint.length) {
      try {
        gmsh.model.occ.fillet(entityTags(gmsh, 3), joint.slice(0, 2), [10], true);
        gmsh.model.occ.synchronize();
      } catch {
        // Fillet is best effort; the unfilleted stand still exercises thin sheets.
      }
    }
  });
}

/**
 * Seed-holder-style carrier tray, the most complex corpus member (~90 B-rep
 * faces): a 160x120x16 mm picture frame with a through window, eight
 * scalloped cradle pockets across the top of each long rail (16 half-round
 * grooves), four counterbored corner bolt holes, a grip notch in each short
 * rail, and filleted outer corners. Models the production part class that
 * exposed the multi-support preflight and picked-face mapping failures.
 */
export async function generateSeedHolderTrayStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const frame = gmsh.model.occ.addBox(0, 0, 0, 160, 120, 16);
    const cutters: number[] = [];
    // Through window leaving 24 mm rails on every side.
    cutters.push(gmsh.model.occ.addBox(24, 24, -1, 112, 72, 18));
    // Eight scallop cradles across the top of each long rail: half-round
    // grooves from Y-axis cylinders centered on the top surface.
    for (let pocket = 0; pocket < 8; pocket += 1) {
      const x = 34 + pocket * 13;
      cutters.push(gmsh.model.occ.addCylinder(x, -1, 16, 0, 26, 0, 6.5));
      cutters.push(gmsh.model.occ.addCylinder(x, 95, 16, 0, 26, 0, 6.5));
      // Drainage bore up through each cradle floor: a 4 mm hole whose top
      // pierces the scallop cylinder, forcing curved-curved boolean seams and
      // a 40:1 part-to-feature scale ratio.
      cutters.push(gmsh.model.occ.addCylinder(x, 12, -1, 0, 0, 11.5, 2));
      cutters.push(gmsh.model.occ.addCylinder(x, 108, -1, 0, 0, 11.5, 2));
    }
    // Counterbored corner bolt holes: 8 mm through bore, 14 mm x 5 mm seat.
    for (const [x, y] of [[12, 12], [148, 12], [12, 108], [148, 108]] as const) {
      cutters.push(gmsh.model.occ.addCylinder(x, y, -1, 0, 0, 18, 4));
      cutters.push(gmsh.model.occ.addCylinder(x, y, 11, 0, 0, 6, 7));
    }
    // Grip notches through the outer wall of each short rail.
    cutters.push(gmsh.model.occ.addBox(-1, 50, 8, 13, 20, 9));
    cutters.push(gmsh.model.occ.addBox(148, 50, 8, 13, 20, 9));
    gmsh.model.occ.cut([3, frame], cutters.flatMap((cutter) => [3, cutter]));
    gmsh.model.occ.synchronize();
    // Fillet the four outer vertical corner edges (best effort).
    const corners = entityTags(gmsh, 1).filter((tag) => {
      const bounds = gmsh.model.getBoundingBox(1, tag);
      const vertical = Math.abs(bounds.xmax - bounds.xmin) < 0.1 && Math.abs(bounds.ymax - bounds.ymin) < 0.1 && bounds.zmax - bounds.zmin > 15;
      const atCornerX = Math.abs(bounds.xmin) < 0.1 || Math.abs(bounds.xmin - 160) < 0.1;
      const atCornerY = Math.abs(bounds.ymin) < 0.1 || Math.abs(bounds.ymin - 120) < 0.1;
      return vertical && atCornerX && atCornerY;
    });
    if (corners.length) {
      try {
        gmsh.model.occ.fillet(entityTags(gmsh, 3), corners, [6], true);
        gmsh.model.occ.synchronize();
      } catch {
        // Fillet is best effort; the sharp-cornered tray still exercises the pipeline.
      }
    }
  });
}

/** Thin-walled open tray: 60x40x30 mm outer shell with uniform 2 mm walls/floor and an open top. */
export async function generateThinWalledTrayStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const outer = gmsh.model.occ.addBox(0, 0, 0, 60, 40, 30);
    // Inner cut protrudes past the top face so the tray opens up.
    const inner = gmsh.model.occ.addBox(2, 2, 2, 56, 36, 30);
    gmsh.model.occ.cut([3, outer], [3, inner]);
    gmsh.model.occ.synchronize();
  });
}

/**
 * T-bar exported as TWO UNFUSED solids that interpenetrate (the cross-bar
 * overlaps the arm's first 10 mm), like the failing "CAE Load Test" upload
 * class: a 160x20x10 mm arm with an 8 mm bore near the tip, plus a
 * 20x60x10 mm cross-bar. Exercises the multi-body fusion stage — meshed
 * per-volume this double-counts the overlap and can never form one component.
 */
export async function generateOverlappingTBarStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const arm = gmsh.model.occ.addBox(0, -10, 0, 160, 20, 10);
    gmsh.model.occ.addBox(-10, -30, 0, 20, 60, 10);
    const bore = gmsh.model.occ.addCylinder(150, 0, -1, 0, 0, 12, 4);
    gmsh.model.occ.cut([3, arm], [3, bore]);
    gmsh.model.occ.synchronize();
  });
}

/**
 * The same T-bar as two UNFUSED solids that exactly touch at the x=0 plane
 * (coincident faces, no interpenetration). Meshed per-volume the coincident
 * faces get independent, non-matching triangulations, so the two bodies never
 * share nodes and the solver rejects the mesh as two components.
 */
export async function generateTouchingTBarStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const arm = gmsh.model.occ.addBox(0, -10, 0, 160, 20, 10);
    gmsh.model.occ.addBox(-10, -30, 0, 10, 60, 10);
    const bore = gmsh.model.occ.addCylinder(150, 0, -1, 0, 0, 12, 4);
    gmsh.model.occ.cut([3, arm], [3, bore]);
    gmsh.model.occ.synchronize();
  });
}

/** Two 40x20x10 mm bars separated by a 5 mm air gap: fusion must leave disjoint bodies alone. */
export async function generateDisjointBarsStep(): Promise<string> {
  return withOccSession((gmsh) => {
    gmsh.model.occ.addBox(0, 0, 0, 40, 20, 10);
    gmsh.model.occ.addBox(45, 0, 0, 40, 20, 10);
    gmsh.model.occ.synchronize();
  });
}

/**
 * Two UNFUSED 20x20 mm bars in series along X that exactly touch at x=60:
 * a 60 mm bar and a 40 mm bar. Per-body material fixture (plan 036 R1.3).
 */
export async function generateSeriesBarsStep(): Promise<string> {
  return withOccSession((gmsh) => {
    gmsh.model.occ.addBox(0, 0, 0, 60, 20, 20);
    gmsh.model.occ.addBox(60, 0, 0, 40, 20, 20);
    gmsh.model.occ.synchronize();
  });
}

/** Three UNFUSED 20x20 mm bars of 30 mm in series along X, each end on the next. */
export async function generateThreeBarsStep(): Promise<string> {
  return withOccSession((gmsh) => {
    for (const x of [0, 30, 60]) gmsh.model.occ.addBox(x, 0, 0, 30, 20, 20);
    gmsh.model.occ.synchronize();
  });
}

/**
 * A small boss on a block: 100x40x20 mm block with an 8x8 mm boss centred on
 * its top. A coarse mesh covers each 8 x `bossHeightMm` boss side with two
 * triangles.
 */
export async function generateSmallBossStep(bossHeightMm = 2): Promise<string> {
  return withOccSession((gmsh) => {
    const block = gmsh.model.occ.addBox(0, 0, 0, 100, 40, 20);
    const boss = gmsh.model.occ.addBox(46, 16, 20, 8, 8, bossHeightMm);
    gmsh.model.occ.fuse([3, block], [3, boss]);
    gmsh.model.occ.synchronize();
  });
}

/**
 * An L-bracket with two bolt holes and a filleted corner, `lengthMm` long.
 * Every dimension scales with it: the walls are a tenth of the length.
 */
export async function generateBoltedBracketStep(lengthMm: number): Promise<string> {
  return withOccSession((gmsh) => {
    const { occ } = gmsh.model;
    const unit = lengthMm / 100;
    const at = (...values: number[]) => values.map((value) => value * unit) as [number, number, number, number, number, number];
    const base = occ.addBox(...at(0, 0, 0, 100, 60, 10));
    const upright = occ.addBox(...at(0, 0, 0, 10, 60, 80));
    const corner = occ.addBox(...at(10, 0, 10, 8, 60, 8));
    const fillet = occ.addCylinder(...at(18, 0, 18, 0, 60, 0), 8 * unit);
    occ.cut([3, corner], [3, fillet]);
    occ.fuse([3, base], [3, upright, 3, corner]);
    occ.synchronize();
    const [bracket] = entityTags(gmsh, 3);
    const holes = [15, 45].map((y) => occ.addCylinder(...at(75, y, -1, 0, 0, 12), 5 * unit));
    occ.cut([3, bracket!], holes.flatMap((hole) => [3, hole]));
    occ.synchronize();
  });
}

/**
 * Two UNFUSED bodies: a 10 mm wide strip lying across the middle of a
 * 100x40x10 mm plate. Meshed conformally, the strip splits the plate's single
 * top face into a covered middle and two exposed 45x40 mm halves.
 */
export async function generateStripOnPlateStep(): Promise<string> {
  return withOccSession((gmsh) => {
    gmsh.model.occ.addBox(0, 0, 0, 100, 40, 10);
    gmsh.model.occ.addBox(45, 0, 10, 10, 40, 10);
    gmsh.model.occ.synchronize();
  });
}

/** Two UNFUSED bodies: a pin through a 40x40x20 mm block, thinner than its bore by twice the clearance. */
export async function generatePinInBlockStep(clearanceMm = 0, boreRadiusMm = 5): Promise<string> {
  return withOccSession((gmsh) => {
    const { occ } = gmsh.model;
    const block = occ.addBox(0, 0, 0, 40, 40, 20);
    occ.cut([3, block], [3, occ.addCylinder(20, 20, -1, 0, 0, 22, boreRadiusMm)]);
    occ.addCylinder(20, 20, -10, 0, 0, 40, boreRadiusMm - clearanceMm);
    occ.synchronize();
  });
}

/** Two UNFUSED bodies that overlap: a ball of 20 mm diameter over the end of a rod of 12 mm, 60 mm long. */
export async function generateRodWithBallStep(): Promise<string> {
  return withOccSession((gmsh) => {
    gmsh.model.occ.addCylinder(0, 0, 0, 0, 0, 60, 6);
    gmsh.model.occ.addSphere(0, 0, 64, 10);
    gmsh.model.occ.synchronize();
  });
}

/** Two UNFUSED bodies that touch at a point: a ball of 16 mm diameter on a 40x40x10 mm plate. */
export async function generateBallOnPlateStep(): Promise<string> {
  return withOccSession((gmsh) => {
    gmsh.model.occ.addBox(0, 0, 0, 40, 40, 10);
    gmsh.model.occ.addSphere(20, 20, 18, 8);
    gmsh.model.occ.synchronize();
  });
}

/** Two UNFUSED 20x20x10 mm blocks that touch only along one upright edge. */
export async function generateBlocksEdgeToEdgeStep(): Promise<string> {
  return withOccSession((gmsh) => {
    gmsh.model.occ.addBox(0, 0, 0, 20, 20, 10);
    gmsh.model.occ.addBox(20, 20, 0, 20, 20, 10);
    gmsh.model.occ.synchronize();
  });
}

/** The same 20x20x10 mm block twice, or the same ball of 16 mm diameter. */
export async function generateSameBodyTwiceStep(shape: "block" | "ball" = "block"): Promise<string> {
  return withOccSession((gmsh) => {
    for (let time = 0; time < 2; time += 1) {
      if (shape === "block") gmsh.model.occ.addBox(0, 0, 0, 20, 20, 10);
      else gmsh.model.occ.addSphere(0, 0, 0, 8);
    }
    gmsh.model.occ.synchronize();
  });
}

/** The same 10 mm cube twice. */
export async function generateSameCubeTwiceStep(): Promise<string> {
  return withOccSession((gmsh) => {
    for (let time = 0; time < 2; time += 1) gmsh.model.occ.addBox(0, 0, 0, 10, 10, 10);
    gmsh.model.occ.synchronize();
  });
}

/** Three UNFUSED bodies: the same 20x20x10 mm block twice, on a 40x40x10 mm plate that comes last in the file. */
export async function generateSameBlockTwiceOnPlateStep(): Promise<string> {
  return withOccSession((gmsh) => {
    for (let time = 0; time < 2; time += 1) gmsh.model.occ.addBox(10, 10, 0, 20, 20, 10);
    gmsh.model.occ.addBox(0, 0, -10, 40, 40, 10);
    gmsh.model.occ.synchronize();
  });
}

/** Three UNFUSED bodies: two 20 mm cubes on a 60x60x10 mm plate that touch each other only along one upright edge, at x = y = 30. */
export async function generateCornerBlocksStep(): Promise<string> {
  return withOccSession((gmsh) => {
    gmsh.model.occ.addBox(0, 0, 0, 60, 60, 10);
    gmsh.model.occ.addBox(10, 10, 10, 20, 20, 20);
    gmsh.model.occ.addBox(30, 30, 10, 20, 20, 20);
    gmsh.model.occ.synchronize();
  });
}

/** Two UNFUSED bodies: a pin of 10 mm in a clamp of 40x40x20 mm with a slit of 6 mm, as some CAD programs write them: with splines for all faces, the round ones in two halves. Those of the pin meet in other places than those of the clamp. */
export async function generateSplinePinStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const { occ } = gmsh.model;
    /** The face inside these lines and arcs; an arc has a point in its middle. */
    const face = (z: number, parts: ReadonlyArray<{ from: [number, number]; through?: [number, number] }>) => {
      const points = parts.map(({ from }) => occ.addPoint(...from, z));
      const curves = parts.map(({ through }, k) => {
        const ends = [points[k]!, points[(k + 1) % points.length]!] as const;
        if (!through) return occ.addLine(...ends);
        const middle = occ.addPoint(...through, z);
        const arc = occ.addCircleArc(ends[0], middle, ends[1], -1, false);
        // A point that belongs to nothing would become a part of its own in the file.
        occ.remove([0, middle]);
        return arc;
      });
      return occ.addPlaneSurface([occ.addCurveLoop(curves)]);
    };
    const clamp = face(0, [
      { from: [0, 0] }, { from: [40, 0] }, { from: [40, 17] },
      { from: [24, 17], through: [20, 15] }, { from: [15, 20], through: [20, 25] },
      { from: [24, 23] }, { from: [40, 23] }, { from: [40, 40] }, { from: [0, 40] },
    ]);
    const pin = face(-10, [{ from: [20, 15], through: [25, 20] }, { from: [20, 25], through: [15, 20] }]);
    for (const [base, height] of [[clamp, 20], [pin, 40]] as const) {
      occ.extrude([2, base], 0, 0, height);
      occ.remove([2, base]);
    }
    occ.synchronize();
    occ.convertToNURBS(entityTags(gmsh, 3).flatMap((tag) => [3, tag]));
    occ.synchronize();
  });
}

/** Two UNFUSED bodies: a thin pin in a 40x40x20 mm block, both 2 mm wide in the lower half and 3.2 mm in the upper one. */
export async function generateSteppedPinStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const { occ } = gmsh.model;
    const steppedBar = (below: number, above: number) => occ.fuse([3, occ.addCylinder(20, 20, -below, 0, 0, 10 + below, 1)], [3, occ.addCylinder(20, 20, 10, 0, 0, 10 + above, 1.6)]);
    const block = occ.addBox(0, 0, 0, 40, 40, 20);
    steppedBar(1, 1);
    occ.synchronize();
    const [cutter] = entityTags(gmsh, 3).filter((tag) => tag !== block);
    occ.cut([3, block], [3, cutter!]);
    steppedBar(5, 5);
    occ.synchronize();
  });
}

/** Two UNFUSED bodies: a pin of 12 mm diameter through a 40x40x20 mm block, with a head that stays 0.4 mm above it. */
export async function generateHeadedPinStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const { occ } = gmsh.model;
    const block = occ.addBox(0, 0, 0, 40, 40, 20);
    occ.cut([3, block], [3, occ.addCylinder(20, 20, -1, 0, 0, 22, 6)]);
    const pin = occ.addCylinder(20, 20, -5, 0, 0, 26, 6);
    occ.fuse([3, pin], [3, occ.addCylinder(20, 20, 20.4, 0, 0, 5, 10)]);
    occ.synchronize();
  });
}

/** Two UNFUSED 40x40x10 mm plates, one on the edge of the other, where they overlap by `lapMm`. */
export async function generateLappedPlatesStep(lapMm: number): Promise<string> {
  return withOccSession((gmsh) => {
    gmsh.model.occ.addBox(0, 0, 0, 40, 40, 10);
    gmsh.model.occ.addBox(40 - lapMm, 0, 10, 40, 40, 10);
    gmsh.model.occ.synchronize();
  });
}

/** Two UNFUSED bodies that touch along a line: a roller of 12 mm diameter on a 40x40x10 mm plate. */
export async function generateRollerOnPlateStep(): Promise<string> {
  return withOccSession((gmsh) => {
    gmsh.model.occ.addBox(0, 0, 0, 40, 40, 10);
    gmsh.model.occ.addCylinder(0, 20, 16, 40, 0, 0, 6);
    gmsh.model.occ.synchronize();
  });
}

/** 300x3x3 mm bar with a hole of 1.6 mm across it near its end, which a mesh of the bar goes around in few facets. */
export async function generateLongBarStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const bar = gmsh.model.occ.addBox(0, 0, 0, 300, 3, 3);
    gmsh.model.occ.cut([3, bar], [3, gmsh.model.occ.addCylinder(290, 1.5, -1, 0, 0, 5, 0.8)]);
    gmsh.model.occ.synchronize();
  });
}

/** 60x40x20 mm block with a slot of 0.01 mm that goes in 40 mm from its side, so that two of its own faces lie on each other. */
export async function generateSlottedBlockStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const block = gmsh.model.occ.addBox(0, 0, 0, 60, 40, 20);
    gmsh.model.occ.cut([3, block], [3, gmsh.model.occ.addBox(-1, 10, 9, 41, 20, 0.01)]);
    gmsh.model.occ.synchronize();
  });
}

/**
 * 80x40x10 mm plate with a 16 mm bore along Z at (25, 20), whose wall is split
 * into two half faces as many CAD systems export it, and a 10 mm bore through
 * (58, 20, 5) that leans 20 degrees from Z towards +X.
 */
export async function generateSplitBorePlateStep(): Promise<string> {
  return withOccSession((gmsh) => {
    const { occ } = gmsh.model;
    const plate = occ.addBox(0, 0, 0, 80, 40, 10);
    for (const turn of [0, Math.PI]) {
      const half = occ.addCylinder(25, 20, -1, 0, 0, 12, 8, -1, Math.PI);
      occ.rotate([3, half], 25, 20, 0, 0, 0, 1, turn);
      occ.cut([3, plate], [3, half]);
    }
    const [x, z] = [Math.sin(Math.PI / 9), Math.cos(Math.PI / 9)];
    occ.cut([3, plate], [3, occ.addCylinder(58 - 10 * x, 20, 5 - 10 * z, 20 * x, 0, 20 * z, 5)]);
    occ.synchronize();
  });
}

/**
 * Two 10 mm thick triangular wedges that make up one 40x40 mm square. Both
 * have the same bounding box and the same volume; only their centroids differ.
 */
export async function generateDiagonalWedgesStep(): Promise<string> {
  return withOccSession((gmsh) => {
    for (const corners of [[[0, 0], [40, 0], [40, 40]], [[0, 0], [40, 40], [0, 40]]]) {
      const points = corners.map(([x, y]) => gmsh.model.occ.addPoint(x!, y!, 0));
      const lines = points.map((point, index) => gmsh.model.occ.addLine(point, points[(index + 1) % points.length]!));
      gmsh.model.occ.extrude([2, gmsh.model.occ.addPlaneSurface([gmsh.model.occ.addCurveLoop(lines)])], 0, 0, 10);
    }
    gmsh.model.occ.synchronize();
  });
}

async function withOccSession(build: (gmsh: GmshApi) => void): Promise<string> {
  const gmsh = await loadGmshWasm();
  gmsh.initialize();
  gmsh.option.setNumber("General.Verbosity", 2);
  try {
    build(gmsh);
    gmsh.write("/fixture.step");
    return gmsh.FS.readFile("/fixture.step", { encoding: "utf8" }) as string;
  } finally {
    try {
      gmsh.finalize();
    } catch {
      // finalize after OCC failures can throw; the module instance is discarded either way.
    }
  }
}

function entityTags(gmsh: GmshApi, dimension: number): number[] {
  const flat = gmsh.model.getEntities(dimension).dimTags;
  const tags: number[] = [];
  for (let index = 1; index < flat.length; index += 2) {
    tags.push(flat[index]!);
  }
  return tags;
}
