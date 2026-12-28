import { readProjectFile, type ProjectFileRead } from "@cut/parsers/asset-resolution";
import { isPrivateFileUnder, isStudioPrivatePath } from "@cut/parsers/private-path";

export function readLinkedProjectFile(projectDir: string, path: string): ProjectFileRead {
  if (isPrivateFileUnder(projectDir, path, isStudioPrivatePath)) return { kind: "missing" };
  return readProjectFile(path);
}
