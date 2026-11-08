// WebP for the main process, which has no encoder or decoder of its own: see
// electron/lib/codec.cjs. Pixels cross as BGRA, the order the rest of the app
// keeps them in; a canvas wants RGBA.
function swapRedAndBlue(pixels) {
  for (let i = 0; i < pixels.length; i += 4) {
    const blue = pixels[i];
    pixels[i] = pixels[i + 2];
    pixels[i + 2] = blue;
  }
}

async function encode({ bitmap, width, height, quality }) {
  swapRedAndBlue(bitmap);
  const canvas = new OffscreenCanvas(width, height);
  const pixels = new Uint8ClampedArray(bitmap.buffer, bitmap.byteOffset, width * height * 4);
  canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
  // A format the canvas cannot write comes back as PNG rather than as an error.
  if (blob.type !== 'image/webp') throw new Error('this build cannot encode WebP');
  return { bytes: new Uint8Array(await blob.arrayBuffer()) };
}

async function decode({ bytes }) {
  const picture = await createImageBitmap(new Blob([bytes]));
  const { width, height } = picture;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(picture, 0, 0);
  picture.close();
  const { data } = context.getImageData(0, 0, width, height);
  swapRedAndBlue(data);
  return { bitmap: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width, height };
}

window.snapture.codec.onJob(async (job) => {
  try {
    const result = job.op === 'encode' ? await encode(job) : await decode(job);
    window.snapture.codec.done({ id: job.id, ...result });
  } catch (err) {
    window.snapture.codec.done({ id: job.id, error: String(err?.message ?? err) });
  }
});
