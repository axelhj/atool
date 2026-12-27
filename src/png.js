import { crc32, inflateSync } from 'node:zlib';
import { InputError } from './markdown.js';

export const PNG_LIMIT = 8 * 1024 * 1024;
export const LINKED_PNG_LIMIT = 10 * 1024 * 1024;
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const legalDepths = new Map([[0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]]]);
const channels = new Map([[0, 1], [2, 3], [3, 1], [4, 2], [6, 4]]);
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function validPixels(parts, width, height, bitsPerPixel, interlaced) {
  const passes = (interlaced ? adam7 : [[0, 0, 1, 1]]).map(([x, y, dx, dy]) => {
    const columns = Math.ceil((width - x) / dx);
    const rows = Math.ceil((height - y) / dy);
    return { rows, stride: 1 + Math.ceil(columns * bitsPerPixel / 8), columns };
  }).filter(pass => pass.columns > 0 && pass.rows > 0);
  const expected = passes.reduce((sum, { rows, stride }) => sum + rows * stride, 0);
  if (expected > 96 * 1024 * 1024) return false;
  const compressed = Buffer.concat(parts);
  const { buffer, engine } = inflateSync(compressed, { maxOutputLength: expected, info: true });
  if (engine.bytesWritten !== compressed.length || buffer.length !== expected) return false;
  let offset = 0;
  for (const { rows, stride } of passes) {
    for (let row = 0; row < rows; row++, offset += stride) if (buffer[offset] > 4) return false;
  }
  return true;
}

export function validatePng(encoded, limit = PNG_LIMIT) {
  const invalid = () => new InputError('Attachment must be a valid PNG of at most ' + (limit / 1024 ** 2) + ' MiB.');
  if (typeof encoded !== 'string' || encoded.length > Math.ceil(limit / 3) * 4 ||
      /[^A-Za-z0-9+/=]/.test(encoded)) throw invalid();
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) throw invalid();
  return validatePngBytes(bytes, limit);
}

export function validatePngBytes(bytes, limit = PNG_LIMIT) {
  const invalid = () => new InputError('Attachment must be a valid PNG of at most ' + (limit / 1024 ** 2) + ' MiB.');
  if (bytes.length > limit ||
      !bytes.subarray(0, 8).equals(signature)) throw invalid();

  const data = [];
  let hasPalette = false;
  let endedData = false;
  let width;
  let height;
  let color;
  let depth;
  let interlaced;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + size + 8;
    if (end + 4 > bytes.length) throw invalid();
    const kind = bytes.toString('latin1', offset + 4, offset + 8);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(kind) ||
        crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) throw invalid();

    if (offset === 8) {
      if (kind !== 'IHDR' || size !== 13) throw invalid();
      width = bytes.readUInt32BE(offset + 8);
      height = bytes.readUInt32BE(offset + 12);
      depth = bytes[offset + 16];
      color = bytes[offset + 17];
      interlaced = bytes[offset + 20];
      if (!width || !height || width * height > 40_000_000 ||
          !legalDepths.get(color)?.includes(depth) ||
          bytes[offset + 18] !== 0 || bytes[offset + 19] !== 0 || interlaced > 1) throw invalid();
    } else if (kind === 'PLTE') {
      const max = color === 3 ? 3 * 2 ** depth : 768;
      if (data.length || hasPalette || color === 0 || color === 4 || !size || size > max || size % 3) throw invalid();
      hasPalette = true;
    } else if (kind === 'IDAT') {
      if (endedData || (color === 3 && !hasPalette)) throw invalid();
      data.push(bytes.subarray(offset + 8, end));
    } else if (kind === 'IEND') {
      if (!data.length || size !== 0 || end + 4 !== bytes.length) throw invalid();
      try {
        if (!validPixels(data, width, height, channels.get(color) * depth, interlaced)) throw invalid();
      } catch {
        throw invalid();
      }
      return bytes;
    } else if (kind[0] === kind[0].toUpperCase()) {
      throw invalid();
    }
    if (data.length && kind !== 'IDAT') endedData = true;
    offset = end + 4;
  }
  throw invalid();
}
