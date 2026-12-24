// Snapshot of the core as text for the webview state (JSON only): gzip, then Base64.

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([data as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function packSnapshot(data: Uint8Array): Promise<string> {
  const zipped = await pipe(data, new CompressionStream('gzip'));
  let s = '';
  for (let i = 0; i < zipped.length; i += 0x8000) s += String.fromCharCode(...zipped.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function unpackSnapshot(text: string): Promise<Uint8Array> {
  return pipe(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)), new DecompressionStream('gzip'));
}
