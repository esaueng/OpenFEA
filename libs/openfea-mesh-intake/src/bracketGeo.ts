// The measure of the bracket sample from its dimensions (solver frame, mm: X
// along the base, Y through the depth, Z up).

export type BracketGeometryDescriptor = {
  base?: {
    length?: number;
    width?: number;
    height?: number;
  };
  upright?: {
    height?: number;
    width?: number;
    thickness?: number;
    depth?: number;
  };
  gusset?: {
    length?: number;
    height?: number;
    thickness?: number;
  };
  rib?: {
    length?: number;
    height?: number;
    thickness?: number;
  };
  holes?: Array<{
    center?: [number, number, number];
    diameter?: number;
  }>;
  baseLength?: number;
  baseDepth?: number;
  baseHeight?: number;
  uprightHeight?: number;
  uprightWidth?: number;
  uprightDepth?: number;
  gussetLength?: number;
  gussetHeight?: number;
  gussetThickness?: number;
  loadFaceId?: string;
  supportFaceId?: string;
  holeDiameters?: number[];
  holeCenters?: Array<[number, number, number]>;
};

export type BracketHole = {
  center: [number, number, number];
  radius: number;
};

/** The bores that fit in the solid. */
export function bracketHoles(
  descriptor: BracketGeometryDescriptor,
  bounds: { baseLength: number; baseDepth: number; baseHeight: number; uprightWidth: number; uprightDepth: number; uprightHeight: number }
): BracketHole[] {
  const entries: Array<{ center?: unknown; diameter?: unknown }> = Array.isArray(descriptor.holes) && descriptor.holes.length
    ? descriptor.holes
    : Array.isArray(descriptor.holeCenters)
      ? descriptor.holeCenters.map((center, index) => ({ center, diameter: descriptor.holeDiameters?.[index] }))
      : [];
  const holes: BracketHole[] = [];
  for (const entry of entries) {
    const center = vector3(entry?.center);
    const radius = typeof entry?.diameter === "number" && Number.isFinite(entry.diameter) && entry.diameter > 0 ? entry.diameter / 2 : undefined;
    if (!center || !radius) continue;
    const throughBase = center[2] <= bounds.baseHeight;
    // Base holes are drilled along Z through the base plate; anything higher
    // is drilled along Y through the upright thickness. Skip bores that would
    // breach the host solid's outline.
    const fits = throughBase
      ? center[0] - radius > 0 && center[0] + radius < bounds.baseLength && center[1] - radius > 0 && center[1] + radius < bounds.baseDepth
      : center[0] - radius > 0 && center[0] + radius < bounds.uprightWidth && center[2] - radius > bounds.baseHeight && center[2] + radius < bounds.uprightHeight;
    if (!fits) continue;
    holes.push({ center, radius });
  }
  return holes;
}

function vector3(value: unknown): [number, number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined;
  const components = value.map((component) => Number(component));
  return components.every((component) => Number.isFinite(component)) ? (components as [number, number, number]) : undefined;
}

export function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** The bracket's analytic volume, surface and bore walls, in mm. */
export type BracketMeasure = { volume: number; surfaceArea: number; diagonal: number; bores: Array<{ radius: number; area: number }> };

// So the UI can report the mass of the solid that is meshed and solved, and say
// how fine a mesh would be. Exact for the bracket sample, whose rib and bores do
// not overlap one another.
export function bracketMeasure(descriptor: BracketGeometryDescriptor = {}): BracketMeasure {
  const baseLength = positive(descriptor.base?.length ?? descriptor.baseLength, 120);
  const baseDepth = positive(descriptor.base?.width ?? descriptor.upright?.thickness ?? descriptor.upright?.depth ?? descriptor.baseDepth ?? descriptor.uprightDepth, 34);
  const baseHeight = positive(descriptor.base?.height ?? descriptor.baseHeight, 10);
  const uprightHeight = positive(descriptor.upright?.height ?? descriptor.uprightHeight, 88);
  const uprightWidth = positive(descriptor.upright?.width ?? descriptor.uprightWidth, 18);
  const uprightDepth = positive(descriptor.upright?.thickness ?? descriptor.upright?.depth ?? descriptor.uprightDepth, baseDepth);
  const gussetLength = positive(descriptor.gusset?.length ?? descriptor.rib?.length ?? descriptor.gussetLength, 72);
  const gussetHeight = positive(descriptor.gusset?.height ?? descriptor.rib?.height ?? descriptor.gussetHeight, 58);
  const ribThickness = Math.min(
    positive(descriptor.gusset?.thickness ?? descriptor.rib?.thickness ?? descriptor.gussetThickness, baseDepth),
    baseDepth
  );
  const holes = bracketHoles(descriptor, { baseLength, baseDepth, baseHeight, uprightWidth, uprightDepth, uprightHeight })
    .map((hole) => ({ radius: hole.radius, length: hole.center[2] <= baseHeight ? baseHeight : uprightDepth }));
  const uprightAboveBase = uprightHeight - baseHeight;
  const ribLegX = Math.min(baseLength, uprightWidth + gussetLength) - uprightWidth;
  const ribLegZ = Math.min(uprightHeight, baseHeight + gussetHeight) - baseHeight;

  const solids = baseLength * baseDepth * baseHeight + uprightWidth * uprightDepth * uprightAboveBase + (ribLegX * ribLegZ / 2) * ribThickness;
  const baseSurface = 2 * (baseLength * baseDepth + baseDepth * baseHeight + baseLength * baseHeight);
  // The upright's top replaces the part of the base it stands on.
  const uprightSides = 2 * (uprightWidth + uprightDepth) * uprightAboveBase;
  // The rib adds two triangles and its slope, and covers the two faces it stands on.
  const ribSurface = ribLegX * ribLegZ + (Math.hypot(ribLegX, ribLegZ) - ribLegX - ribLegZ) * ribThickness;
  const total = (value: (hole: { radius: number; length: number }) => number) => holes.reduce((sum, hole) => sum + value(hole), 0);
  return {
    volume: solids - total(({ radius, length }) => Math.PI * radius ** 2 * length),
    surfaceArea: baseSurface + uprightSides + ribSurface + total(({ radius, length }) => 2 * Math.PI * radius * (length - radius)),
    diagonal: Math.hypot(Math.max(baseLength, uprightWidth), Math.max(baseDepth, uprightDepth), uprightHeight),
    bores: holes.map(({ radius, length }) => ({ radius, area: 2 * Math.PI * radius * length }))
  };
}

export function bracketSolidVolumeMm3(descriptor: BracketGeometryDescriptor = {}): number {
  return bracketMeasure(descriptor).volume;
}
