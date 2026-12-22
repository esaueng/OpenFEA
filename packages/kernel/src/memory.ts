/** What a 32-bit WebAssembly memory can address. */
const ADDRESSABLE_BYTES = 4 * 2 ** 30;

/**
 * Memory of this device. Only Chromium-based browsers tell, rounded to a power
 * of two and with an upper limit, so a high value means "at least".
 */
export function deviceMemoryBytes(): number | undefined {
  const { navigator } = globalThis as { navigator?: { deviceMemory?: number } };
  return navigator?.deviceMemory ? navigator.deviceMemory * 2 ** 30 : undefined;
}

/** The most a kernel should use here. On a small device the page, the mesh and the results need the other half. */
export function kernelMemoryBudget(): number {
  return Math.min(ADDRESSABLE_BYTES, (deviceMemoryBytes() ?? Infinity) / 2);
}
