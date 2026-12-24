import type { MeshConnection } from "@openfea/schema";

export type ConnectionType = MeshConnection["type"];

export interface ConnectionDefinition {
  label: string;
  noun: string;
  /** What it does to the parts, in one or two sentences. */
  help: string;
  /** The same in a thermal study, where nothing moves. */
  thermalHelp: string;
}

/** Every way to join two bodies, in the order the panel offers them. */
export const CONNECTION_DEFINITIONS: Record<ConnectionType, ConnectionDefinition> = {
  tie: {
    label: "Tied",
    noun: "tie",
    help: "The faces move as one, as if glued or welded. The meshes on the two sides may differ.",
    thermalHelp: "Heat passes from one face to the other as if the bodies were one."
  },
  contact: {
    label: "Contact",
    noun: "contact",
    help: "The faces slide on each other but stay together. In a static stress study you can then let a contact open, and give it friction.",
    thermalHelp: "Heat passes from one face to the other as if the bodies were one. No contact resistance is added."
  },
  fuse: {
    label: "Fused",
    noun: "fuse",
    help: "The bodies are joined into one before meshing, so they share one mesh.",
    thermalHelp: "The bodies are joined into one before meshing, so they share one mesh."
  }
};

export const CONNECTION_TYPES = Object.keys(CONNECTION_DEFINITIONS) as ConnectionType[];
