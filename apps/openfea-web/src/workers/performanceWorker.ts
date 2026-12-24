import { createResultFrameCache } from "../resultFields";
import { preparePlaybackFrames } from "../resultPlaybackCache";
import { loadModule } from "../lib/loadModule";
import {
  normalizePerformanceWorkerError,
  transferablesForPerformanceWorkerResult,
  type DecodedStlGeometry,
  type PerformanceWorkerRequest,
  type PerformanceWorkerResponse
} from "./performanceProtocol";

type WorkerScope = {
  addEventListener(type: "message", listener: (event: MessageEvent<PerformanceWorkerRequest>) => void): void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

const workerScope = self as unknown as WorkerScope;

workerScope.addEventListener("message", (event) => {
  void handleRequest(event.data);
});

async function handleRequest(request: PerformanceWorkerRequest): Promise<void> {
  try {
    const result = await runOperation(request);
    const response = {
      id: request.id,
      operation: request.operation,
      ok: true,
      result
    } as PerformanceWorkerResponse;
    workerScope.postMessage(response, transferablesForPerformanceWorkerResult(result));
  } catch (error) {
    workerScope.postMessage({
      id: request.id,
      operation: request.operation,
      ok: false,
      error: normalizePerformanceWorkerError(error)
    } satisfies PerformanceWorkerResponse);
  }
}

// The previews need three.js; playback starts without it.
async function runOperation(request: PerformanceWorkerRequest) {
  if (request.operation === "prepareResultFrame") {
    return {
      fields: createResultFrameCache(request.payload.fields).fieldsForFramePosition(request.payload.framePosition)
    };
  }
  if (request.operation === "preparePlaybackFrames") {
    return preparePlaybackFrames(request.payload);
  }
  if (request.operation === "decodeStl") {
    const { normalizedStlGeometryFromBuffer } = await loadModule(() => import("../stlPreview"));
    const geometry = normalizedStlGeometryFromBuffer(request.payload.buffer);
    const positions = geometry.getAttribute("position");
    const normals = geometry.getAttribute("normal");
    if (!positions || !normals) throw new Error("The STL file has no triangles to show.");
    const decoded: DecodedStlGeometry = {
      positions: attributeToFloat32Array(positions),
      normals: attributeToFloat32Array(normals),
      ...(typeof geometry.userData.openfeaVolumeM3 === "number" ? { volumeM3: geometry.userData.openfeaVolumeM3 } : {})
    };
    geometry.dispose();
    return decoded;
  }
  const { stepPreviewFromBase64 } = await loadModule(() => import("../stepPreview"));
  const preview = await stepPreviewFromBase64(request.payload.contentBase64, request.payload.color, {
    includeEdges: false,
    shareMaterials: true,
    lod: "balanced"
  });
  return {
    dimensions: preview.dimensions,
    normalizedBounds: {
      min: preview.normalizedBounds.min.toArray() as [number, number, number],
      max: preview.normalizedBounds.max.toArray() as [number, number, number]
    },
    meshCount: preview.object.children.length
  };
}

function attributeToFloat32Array(attribute: { array: ArrayLike<number> }): Float32Array {
  return attribute.array instanceof Float32Array ? attribute.array : new Float32Array(Array.from(attribute.array));
}
