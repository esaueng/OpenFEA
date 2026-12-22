import { useMemo, type ComponentProps } from "react";
import { Html as DreiHtml } from "@react-three/drei";
import { useThree } from "@react-three/fiber";

/**
 * drei's <Html> attached to the canvas container from the start. On its own it
 * moves to another element once the canvas listens for events, and mounts its
 * content again; when the first mount finishes last, it clears the second and
 * the label is gone.
 */
export function Html(props: ComponentProps<typeof DreiHtml>) {
  const canvas = useThree((state) => state.gl.domElement);
  const container = useMemo(() => ({ current: canvas.parentElement! }), [canvas]);
  return <DreiHtml portal={container} {...props} />;
}
