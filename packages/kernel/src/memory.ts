import { deviceMemoryBytes } from "#device";

export { deviceMemoryBytes };

/** What a 32-bit WebAssembly memory can address. */
const ADDRESSABLE_BYTES = 4 * 2 ** 30;

let allowedBytes = Infinity;

/** Lowers what a kernel may use, from the next one on, for a program that knows it better than the device tells. */
export function setKernelMemoryBudget(bytes: number): void {
  allowedBytes = bytes;
}

/** The most a kernel should use here. On a small device the page, the mesh and the results need the other half. */
export function kernelMemoryBudget(): number {
  return Math.min(ADDRESSABLE_BYTES, allowedBytes, (deviceMemoryBytes() ?? Infinity) / 2);
}
