import { generateChunkBlocks } from "./terrain";
import { buildCulledMesh } from "./mesher";
import type { GenerateRequest, GenerateResponse } from "./protocol";

self.onmessage = (event: MessageEvent<GenerateRequest>) => {
  const { cx, cz, seed } = event.data;

  const blocks = generateChunkBlocks(seed, cx, cz);
  const { solid, water } = buildCulledMesh(blocks);

  const response: GenerateResponse = {
    cx, cz, blocks,
    positions: solid.positions, normals: solid.normals, uvs: solid.uvs,
    waterPositions: water.positions, waterNormals: water.normals, waterUvs: water.uvs
  };
  const transfer = [
    blocks.buffer,
    solid.positions.buffer, solid.normals.buffer, solid.uvs.buffer,
    water.positions.buffer, water.normals.buffer, water.uvs.buffer
  ];
  (self as unknown as Worker).postMessage(response, transfer);
};
