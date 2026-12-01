// Nhận diện ảnh bằng magic bytes (KHÔNG tin đuôi file / mimetype do trình duyệt gửi) và đọc kích thước.
// Hỗ trợ JPEG, PNG, WebP — đúng các định dạng zca-js gửi được dưới dạng ảnh.

export const MAX_DIMENSION = 12000;

/**
 * @param {Buffer} buf
 * @returns {{ ext: 'jpg'|'png'|'webp', mime: string, width: number, height: number } | null}
 */
export function inspectImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 32) return null;
  let info = null;
  try {
    if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG' && buf.readUInt32BE(4) === 0x0d0a1a0a) {
      if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
      info = { ext: 'png', mime: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    } else if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      info = jpegSize(buf);
    } else if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      info = webpSize(buf);
    }
  } catch {
    return null;
  }
  if (!info || !(info.width > 0) || !(info.height > 0)) return null;
  if (info.width > MAX_DIMENSION || info.height > MAX_DIMENSION) return null;
  return info;
}

function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    let marker = buf[i + 1];
    while (marker === 0xff && i + 2 < buf.length) { i += 1; marker = buf[i + 1]; }
    // Marker không có độ dài
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) {
      return { ext: 'jpg', mime: 'image/jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

function webpSize(buf) {
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    return { ext: 'webp', mime: 'image/webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return null;
    const b = buf.readUInt32LE(21);
    return { ext: 'webp', mime: 'image/webp', width: (b & 0x3fff) + 1, height: ((b >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    return { ext: 'webp', mime: 'image/webp', width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  return null;
}
