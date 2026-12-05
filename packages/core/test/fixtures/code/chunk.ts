export interface Chunk {
  text: string;
  start: number;
  end: number;
}

export function parseChunk(input: string): Chunk[] {
  return splitChunks(input);
}

function splitChunks(input: string): Chunk[] {
  return input.split("\n\n").map((text, i) => ({ text, start: i, end: i }));
}