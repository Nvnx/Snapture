// Screenshots cross the IPC boundary as raw BGRA pixels rather than PNG data
// URLs. Encoding a whole desktop to PNG, base64-ing it, then decoding it again
// cost hundreds of milliseconds before the overlay could even appear.
export async function bitmapFromTransfer({ bitmap, width, height }) {
  const bytes = bitmap instanceof Uint8Array ? bitmap : new Uint8Array(bitmap);
  const rgba = new Uint8ClampedArray(width * height * 4);

  const src = new Uint32Array(bytes.buffer, bytes.byteOffset, (width * height * 4) / 4);
  const dst = new Uint32Array(rgba.buffer);
  // Little-endian: BGRA bytes read as 0xAARRGGBB, RGBA bytes as 0xAABBGGRR,
  // so red and blue swap places. Screenshots are opaque, so alpha is forced.
  for (let i = 0; i < src.length; i += 1) {
    const px = src[i];
    dst[i] = 0xff000000 | (px & 0x0000ff00) | ((px & 0x00ff0000) >>> 16) | ((px & 0x000000ff) << 16);
  }

  return createImageBitmap(new ImageData(rgba, width, height));
}
