export type ZipEntry = { name: string; file: File };

const encoder = new TextEncoder();
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTimestamp(date: Date): { time: number; day: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  };
}

function uniqueName(rawName: string, used: Set<string>): string {
  const clean = rawName.replaceAll("/", "_").replaceAll("\\", "_").replace(/[\x00-\x1f]/g, "_").slice(0, 240) || "file";
  if (!used.has(clean.toLowerCase())) {
    used.add(clean.toLowerCase());
    return clean;
  }
  const dot = clean.lastIndexOf(".");
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  const extension = dot > 0 ? clean.slice(dot) : "";
  let suffix = 2;
  while (used.has(`${stem} (${suffix})${extension}`.toLowerCase())) suffix += 1;
  const result = `${stem} (${suffix})${extension}`;
  used.add(result.toLowerCase());
  return result;
}

export async function createZipBlob(entries: ZipEntry[]): Promise<Blob> {
  if (!entries.length) throw new Error("There are no files to put in the ZIP archive.");
  if (entries.length > 65_535) throw new Error("Too many files for a standard ZIP archive.");
  const localParts: BlobPart[] = [];
  const centralParts: BlobPart[] = [];
  const usedNames = new Set<string>();
  let localOffset = 0;
  let centralSize = 0;

  for (const entry of entries) {
    const name = uniqueName(entry.name, usedNames);
    const nameBytes = encoder.encode(name);
    const data = await entry.file.arrayBuffer();
    const size = data.byteLength;
    if (size > 0xffffffff || localOffset > 0xffffffff || localOffset + 30 + nameBytes.length + size > 0xffffffff) {
      throw new Error("This collection is too large for a standard ZIP archive (4 GB limit).");
    }
    const crc = crc32(new Uint8Array(data));
    const stamp = dosTimestamp(new Date(entry.file.lastModified || Date.now()));
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, stamp.time, true);
    lv.setUint16(12, stamp.day, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    localParts.push(local.buffer as ArrayBuffer, data);
    localOffset += local.byteLength + size;

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, stamp.time, true);
    cv.setUint16(14, stamp.day, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, localOffset - local.byteLength - size, true);
    central.set(nameBytes, 46);
    centralParts.push(central.buffer as ArrayBuffer);
    centralSize += central.byteLength;
  }

  if (localOffset + centralSize > 0xffffffff) {
    throw new Error("This collection is too large for a standard ZIP archive (4 GB limit).");
  }
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, localOffset, true);
  ev.setUint16(20, 0, true);
  return new Blob([...localParts, ...centralParts, end.buffer as ArrayBuffer], { type: "application/zip" });
}
