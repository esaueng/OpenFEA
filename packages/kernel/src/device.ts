/**
 * Memory of this device. Only Chromium-based browsers tell, rounded to a power
 * of two and with an upper limit, so a high value means "at least".
 */
export function deviceMemoryBytes(): number | undefined {
  const { navigator } = globalThis as { navigator?: { deviceMemory?: number } };
  return navigator?.deviceMemory ? navigator.deviceMemory * 2 ** 30 : undefined;
}
