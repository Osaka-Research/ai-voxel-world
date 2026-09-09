export interface GenerateRequest {
  cx: number;
  cz: number;
  seed: number;
}

export interface GenerateResponse {
  cx: number;
  cz: number;
  blocks: Uint8Array;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  waterPositions: Float32Array;
  waterNormals: Float32Array;
  waterUvs: Float32Array;
}
