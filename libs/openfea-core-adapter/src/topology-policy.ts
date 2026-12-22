/** Dimensionless policies for mapping display points onto solver topology. */
export const TOPOLOGY_MAPPING_POLICY = Object.freeze({
  /** Machine-precision multiplier used only to protect collapsed-span arithmetic. */
  spanEpsilonMultiplier: 64
});

export function topologySpanTolerance(characteristicLength: number): number {
  return TOPOLOGY_MAPPING_POLICY.spanEpsilonMultiplier * Number.EPSILON * Math.max(0, Math.abs(characteristicLength));
}

export function topologySpanIsUsable(span: number, characteristicLength: number): boolean {
  return Number.isFinite(span) && span > topologySpanTolerance(characteristicLength);
}
