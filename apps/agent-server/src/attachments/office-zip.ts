import { crc32, createInflateRaw } from "node:zlib";

export class LimitError extends Error {}

const maxBytes = 12 * 1024 * 1024;
const maxFiles = 100;

function check(valid: boolean) {
  if (!valid) throw new Error("Invalid Office archive");
}

// Restrict extraction to single-disk ZIP32. Directory order need not match local order.
function directory(zip: Buffer) {
  let end = zip.length - 22;
  while (end >= Math.max(0, zip.length - 22 - 65535)) {
    if (
      zip.readUInt32LE(end) === 0x06054b50 &&
      end + 22 + zip.readUInt16LE(end + 20) === zip.length
    )
      break;
    end--;
  }
  check(end >= 0 && zip.length - end <= 65557 && zip.readUInt32LE(end + 4) === 0);
  const count = zip.readUInt16LE(end + 10);
  const start = zip.readUInt32LE(end + 16);
  check(count === zip.readUInt16LE(end + 8) && start + zip.readUInt32LE(end + 12) === end);
  const entries: number[] = [];
  let offset = start;
  for (let i = 0; i < count; i++) {
    check(offset + 46 <= end && zip.readUInt32LE(offset) === 0x02014b50);
    check(zip.readUInt16LE(offset + 34) === 0);
    entries.push(offset);
    offset +=
      46 +
      zip.readUInt16LE(offset + 28) +
      zip.readUInt16LE(offset + 30) +
      zip.readUInt16LE(offset + 32);
  }
  check(offset === end);
  entries.sort((a, b) => zip.readUInt32LE(a + 42) - zip.readUInt32LE(b + 42));
  return { entries, start };
}

function entryData(zip: Buffer, offset: number, limit: number) {
  const local = zip.readUInt32LE(offset + 42);
  check(local + 30 <= limit && zip.readUInt32LE(local) === 0x04034b50);
  // fflate streaming writers set bit 3 only in the local header.
  const flags = zip.readUInt16LE(local + 6);
  const centralFlags = zip.readUInt16LE(offset + 8);
  const method = zip.readUInt16LE(offset + 10);
  check(
    !(flags & 1) &&
      (flags === centralFlags || flags === (centralFlags | 8)) &&
      method === zip.readUInt16LE(local + 8),
  );
  const nameSize = zip.readUInt16LE(offset + 28);
  const name = zip.subarray(offset + 46, offset + 46 + nameSize);
  const start = local + 30 + nameSize + zip.readUInt16LE(local + 28);
  const end = start + zip.readUInt32LE(offset + 20);
  check(end <= limit && nameSize === zip.readUInt16LE(local + 26));
  check(name.equals(zip.subarray(local + 30, local + 30 + nameSize)));

  // Streaming ZIP writers can put CRC and sizes after the data, with an optional signature.
  const metadata = zip.subarray(offset + 16, offset + 28);
  if (method === 0) check(end - start === metadata.readUInt32LE(8));
  if (flags & 8) {
    check(
      (end + 12 <= limit && metadata.equals(zip.subarray(end, end + 12))) ||
        (end + 16 <= limit &&
          zip.readUInt32LE(end) === 0x08074b50 &&
          metadata.equals(zip.subarray(end + 4, end + 16))),
    );
    for (const field of [0, 4, 8]) {
      const value = zip.readUInt32LE(local + 14 + field);
      check(value === 0 || value === metadata.readUInt32LE(field));
    }
  } else check(metadata.equals(zip.subarray(local + 14, local + 26)));
  return {
    name: name.toString(),
    method,
    data: zip.subarray(start, end),
    size: metadata.readUInt32LE(8),
    crc: metadata.readUInt32LE(),
  };
}

async function inflate(data: Buffer, size: number) {
  // Reject impossible DEFLATE ratios before allocating the bounded output.
  check(size <= data.length * 1032);
  const output = Buffer.alloc(size);
  const stream = createInflateRaw();
  stream.end(data);
  let written = 0;
  for await (const chunk of stream) {
    if (!Buffer.isBuffer(chunk)) throw new Error("Invalid ZIP output");
    if (written + chunk.length > size) throw new LimitError();
    written += chunk.copy(output, written);
  }
  check(written === size && stream.bytesWritten === data.length);
  return output;
}

export async function officeFiles(zip: Buffer, pattern: RegExp) {
  const { entries, start } = directory(zip);
  const files = new Map<string, Buffer>();
  let remaining = maxBytes;
  for (const [i, offset] of entries.entries()) {
    const next = i + 1 < entries.length ? zip.readUInt32LE(entries[i + 1] + 42) : start;
    check(next <= start);
    const { name, method, data, size, crc } = entryData(zip, offset, next);
    if (!pattern.test(name)) continue;
    check(!files.has(name) && (method === 0 || method === 8));
    if (files.size >= maxFiles || size > remaining) throw new LimitError();
    const bytes = method === 0 ? data : await inflate(data, size);
    check(bytes.length === size && crc32(bytes) === crc);
    remaining -= bytes.length;
    files.set(name, bytes);
  }
  return files;
}
