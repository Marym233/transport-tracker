// Reads single files out of a large zip without unpacking it to disk.
// Zip files keep their list of contents at the end.
import { open } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { createInflateRaw } from 'node:zlib';

export async function openZip(path) {
  const file = await open(path);
  const entries = new Map();
  try {
    const { size } = await file.stat();
    const read = async (length, position) => {
      const buffer = Buffer.alloc(length);
      await file.read(buffer, 0, length, position);
      return buffer;
    };
    const tail = await read(Math.min(size, 65557), Math.max(0, size - 65557));
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) throw new Error('This is not a complete zip file');
    const list = await read(tail.readUInt32LE(end + 12), tail.readUInt32LE(end + 16));
    for (let at = 0; at < list.length;) {
      const nameLength = list.readUInt16LE(at + 28);
      const name = list.toString('utf8', at + 46, at + 46 + nameLength);
      const start = list.readUInt32LE(at + 42);
      const header = await read(30, start);
      entries.set(name, {
        method: list.readUInt16LE(at + 10), size: list.readUInt32LE(at + 20),
        start: start + 30 + header.readUInt16LE(26) + header.readUInt16LE(28),
      });
      at += 46 + nameLength + list.readUInt16LE(at + 30) + list.readUInt16LE(at + 32);
    }
  } finally { await file.close(); }

  return {
    lines(name) {
      const entry = entries.get(name);
      if (!entry) throw new Error(`${name} is missing from the zip`);
      if (![0, 8].includes(entry.method)) throw new Error(`${name} is packed in a way this app can't read`);
      const raw = createReadStream(path, { start: entry.start, end: entry.start + entry.size - 1 });
      if (entry.method === 0) return createInterface({ input: raw, crlfDelay: Infinity });
      const inflate = createInflateRaw();
      raw.on('error', (error) => inflate.destroy(error));
      return createInterface({ input: raw.pipe(inflate), crlfDelay: Infinity });
    },
  };
}
