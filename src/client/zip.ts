// Reads one file out of a ZIP in the browser, such as the order history in
// the ZIP Amazon sends for a data request. Only the parts needed are read
// from disk; nothing leaves the computer.

const u16 = (v: DataView, at: number) => v.getUint16(at, true);
const u32 = (v: DataView, at: number) => v.getUint32(at, true);

async function bytes(blob: Blob, start: number, end: number) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

/** Names of the files in the ZIP, with where each one starts. */
async function entries(zip: Blob) {
  const tailStart = Math.max(0, zip.size - 65_557);
  const tail = await bytes(zip, tailStart, zip.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a ZIP file');
  const count = u16(tail, eocd + 10);
  const dirSize = u32(tail, eocd + 12);
  const dirAt = u32(tail, eocd + 16);
  const dir = await bytes(zip, dirAt, dirAt + dirSize);
  const out: { name: string; method: number; size: number; offset: number }[] = [];
  const names = new TextDecoder();
  for (let p = 0, n = 0; n < count && p + 46 <= dir.byteLength; n++) {
    if (u32(dir, p) !== 0x02014b50) break;
    const nameLen = u16(dir, p + 28);
    const extra = u16(dir, p + 30);
    const comment = u16(dir, p + 32);
    out.push({
      method: u16(dir, p + 10), size: u32(dir, p + 20), offset: u32(dir, p + 42),
      name: names.decode(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLen)),
    });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

/** The text of the first file whose name matches, or undefined when there is none. */
export async function zipText(zip: Blob, match: RegExp): Promise<string | undefined> {
  const entry = (await entries(zip)).find((e) => match.test(e.name));
  if (!entry) return undefined;
  const head = await bytes(zip, entry.offset, entry.offset + 30);
  if (u32(head, 0) !== 0x04034b50) throw new Error('Damaged ZIP file');
  const start = entry.offset + 30 + u16(head, 26) + u16(head, 28);
  const data = zip.slice(start, start + entry.size);
  if (entry.method === 0) return data.text();
  if (entry.method !== 8) throw new Error('Unsupported ZIP compression');
  return new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
}
