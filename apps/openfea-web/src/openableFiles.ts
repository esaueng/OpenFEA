import { GEOMETRY_FILE_ACCEPT, STL_PREVIEW_SCOPE_NOTE, SUPPORTED_GEOMETRY_FORMAT_LABEL, isSupportedGeometryExtension } from "./geometryFormats";

export const PROJECT_FILE_ACCEPT = ".json,.openfea,.openfea.json,.opencae,.opencae.json,application/json";
export const OPENABLE_FILE_ACCEPT = `${GEOMETRY_FILE_ACCEPT},${PROJECT_FILE_ACCEPT}`;

const PROJECT_EXTENSIONS = ["json", "openfea", "opencae"];

/** What the start page does with the files it was given: open the one part or project, or say why not. */
export function openableFile(files: readonly File[]): { kind: "part" | "project"; file: File } | { kind: "problem"; message: string } {
  const [file] = files;
  if (!file || files.length > 1) return { kind: "problem", message: `These are ${files.length} files. Open one part or one project at a time.` };
  const extension = file.name.split(".").pop()!.trim().toLowerCase();
  if (isSupportedGeometryExtension(extension)) return { kind: "part", file };
  if (PROJECT_EXTENSIONS.includes(extension)) return { kind: "project", file };
  return { kind: "problem", message: `${file.name} is neither a part nor a project. A part is a ${SUPPORTED_GEOMETRY_FORMAT_LABEL} file, a project is an .openfea.json file. ${STL_PREVIEW_SCOPE_NOTE}` };
}
