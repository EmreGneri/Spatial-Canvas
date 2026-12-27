/**
 * MediaPipe's CPU delegate uploads an ImageData to WebGL and reads the very same pixels straight back.
 * That read waits for everything the GPU still has to draw: in Firefox, with the scene on an integrated
 * GPU, 47 of the 59 ms a person mask took. Here the read is answered from the picture just uploaded.
 * Any other read, or one that does not directly follow such an upload, goes to the GPU as before.
 * Call it in a Worker that uses the CPU delegate only.
 */
export function answerFromKnownPixels(gl: WebGL2RenderingContext = WebGL2RenderingContext.prototype) {
  const upload = gl.texImage2D as (...args: unknown[]) => void, read = gl.readPixels as (...args: unknown[]) => void;
  let picture: ImageData | null = null;
  gl.texImage2D = function (this: WebGL2RenderingContext, ...args: unknown[]) {
    const source = args.at(-1);
    picture = source instanceof ImageData ? source : null;
    upload.apply(this, args);
  };
  gl.readPixels = function (this: WebGL2RenderingContext, ...args: unknown[]) {
    const [x, y, width, height, format, type, target, offset = 0] = args, known = picture;
    picture = null;
    if (known && x === 0 && y === 0 && width === known.width && height === known.height
      && format === 0x1908 /* RGBA */ && type === 0x1401 /* UNSIGNED_BYTE */ && target instanceof Uint8Array) target.set(known.data, offset as number);
    else read.apply(this, args);
  };
}
