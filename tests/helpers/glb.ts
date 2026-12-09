import fs from 'node:fs';
import path from 'node:path';

export interface GltfJson {
  asset: { version: string };
  images?: { uri?: string; bufferView?: number }[];
  buffers?: { uri?: string; byteLength: number }[];
  animations?: { name: string }[];
  cameras?: unknown[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  extensions?: Record<string, unknown>;
}

/**
 * Reads a GLB file's 12-byte header and JSON chunk.
 * Returns the GLB version (should be 2) and the parsed glTF JSON.
 */
export function readGlb(file: string): { version: number; json: GltfJson } {
  const buf = fs.readFileSync(file);

  // GLB structure:
  // Header (12 bytes): magic (4), version (4), length (4)
  // Chunk 0 (JSON): chunkLength (4), chunkType (4), chunkData

  const magic = buf.readUInt32LE(0);
  if (magic !== 0x46546C67) { // 'glTF'
    throw new Error(`Not a GLB file: ${file}`);
  }

  const version = buf.readUInt32LE(4);
  const jsonChunkLength = buf.readUInt32LE(12);
  const jsonChunkType = buf.readUInt32LE(16);

  if (jsonChunkType !== 0x4E4F534A) { // 'JSON'
    throw new Error(`Expected JSON chunk: ${file}`);
  }

  const jsonData = buf.subarray(20, 20 + jsonChunkLength);
  const json = JSON.parse(jsonData.toString('utf-8')) as GltfJson;

  return { version, json };
}

/**
 * Validates a GLB against 4.5 theme rules.
 * Returns an array of problem strings (empty if valid).
 */
export function glbProblems(g: { version: number; json: GltfJson }, dir?: string): string[] {
  const problems: string[] = [];
  const { version, json } = g;

  // Rule: must be glTF 2.0 binary
  if (version !== 2) {
    problems.push(`glTF version ${version}, expected 2`);
  }

  // Rule: no Draco or meshopt compression (needs WebAssembly)
  const forbidden = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression'];
  for (const ext of forbidden) {
    if (json.extensionsUsed?.includes(ext)) {
      problems.push(ext);
    }
    if (json.extensionsRequired?.includes(ext)) {
      problems.push(ext);
    }
  }

  // Rule: no material variants, cameras, or lights
  const disallowed = ['KHR_materials_variants', 'KHR_lights_punctual'];
  for (const ext of disallowed) {
    if (json.extensionsUsed?.includes(ext)) {
      problems.push(ext);
    }
  }

  if (json.cameras && json.cameras.length > 0) {
    problems.push('cameras');
  }

  // Rule: URIs must be relative, in-tree, and existing
  const uris = [
    ...(json.images ?? []).map(img => img.uri).filter(Boolean),
    ...(json.buffers ?? []).map(buf => buf.uri).filter(Boolean)
  ] as string[];

  for (const uri of uris) {
    // Check for absolute or parent-relative paths
    if (/^[a-z]+:|^\/|(^|\/)\.\.(\/|$)/i.test(uri)) {
      problems.push(`invalid URI: ${uri}`);
    } else if (dir) {
      // Check if file exists
      const fullPath = path.join(dir, uri);
      if (!fs.existsSync(fullPath)) {
        problems.push(`missing: ${uri}`);
      }
    }
  }

  return problems;
}

/**
 * Creates a fake GLB for testing the validator.
 * Fills in minimal required fields.
 */
export function fakeGlb(json: Partial<GltfJson>): { version: number; json: GltfJson } {
  return {
    version: 2,
    json: {
      asset: { version: '2.0' },
      ...json
    }
  };
}
