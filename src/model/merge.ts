export interface TriangleSoup {
  positions: number[]; // xyz triplets
  colors: number[]; // rgb triplets, same length as positions
}

export interface FaceRange {
  start: number; // first triangle index
  count: number; // number of triangles
}

export interface MergedGeometry {
  positions: Float32Array;
  colors: Float32Array;
  ranges: FaceRange[];
}

// Concatenates non-indexed triangle soups into shared buffers and remembers
// which triangle range belongs to which part.
export function mergeTriangles(parts: TriangleSoup[]): MergedGeometry {
  let totalPositions = 0;
  for (const part of parts) totalPositions += part.positions.length;
  const positions = new Float32Array(totalPositions);
  const colors = new Float32Array(totalPositions);
  const ranges: FaceRange[] = [];
  let offset = 0;
  let triangleStart = 0;
  for (const part of parts) {
    positions.set(part.positions, offset);
    colors.set(part.colors, offset);
    const count = part.positions.length / 9;
    ranges.push({ start: triangleStart, count });
    offset += part.positions.length;
    triangleStart += count;
  }
  return { positions, colors, ranges };
}

export function findBuildingIndex(ranges: FaceRange[], faceIndex: number): number {
  if (!Number.isFinite(faceIndex) || faceIndex < 0) return -1;
  // Ranges are contiguous and sorted by start, so binary search is safe.
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (faceIndex < r.start) hi = mid - 1;
    else if (faceIndex >= r.start + r.count) lo = mid + 1;
    else return mid;
  }
  return -1;
}
