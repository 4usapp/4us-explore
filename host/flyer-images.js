(() => {
  'use strict';
  const inputLimit = 30 * 1024 ** 2;
  const uploadLimit = 8 * 1024 ** 2;
  const targetBytes = uploadLimit - 256 * 1024;
  const maxPixels = 24_000_000;

  function dimensions(bytes, type) {
    const view = new DataView(bytes);
    if (type === 'image/png' && view.byteLength >= 24 &&
        view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
        view.getUint32(12) === 0x49484452) return [view.getUint32(16), view.getUint32(20)];
    if (type === 'image/jpeg' && view.byteLength >= 4 && view.getUint16(0) === 0xffd8) {
      let offset = 2;
      while (offset + 4 <= view.byteLength) {
        if (view.getUint8(offset++) !== 0xff) break;
        while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
        if (offset >= view.byteLength) break;
        const marker = view.getUint8(offset++);
        if (marker === 0xd9 || marker === 0xda) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (offset + 2 > view.byteLength) break;
        const length = view.getUint16(offset);
        if (length < 2 || offset + length > view.byteLength) break;
        if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker) && length >= 8) {
          return [view.getUint16(offset + 5), view.getUint16(offset + 3)];
        }
        offset += length;
      }
    }
    throw Error('We couldn’t read this screenshot. Export it as a JPG or PNG and try again.');
  }

  function bounded(promise, milliseconds, message, lateCleanup = () => {}) {
    return new Promise((resolve, reject) => {
      let expired = false;
      const timer = setTimeout(() => { expired = true; reject(Error(message)); }, milliseconds);
      promise.then(value => {
        clearTimeout(timer);
        if (expired) lateCleanup(value); else resolve(value);
      }, error => { clearTimeout(timer); if (!expired) reject(error); });
    });
  }

  async function prepareFlyer(file, adapters = {}) {
    if (!['image/jpeg','image/png'].includes(file.type) || file.size < 1 || file.size > inputLimit) {
      throw Error('Choose a JPG or PNG screenshot up to 30 MB.');
    }
    const [originalWidth, originalHeight] = dimensions(await file.slice(0,512 * 1024).arrayBuffer(), file.type);
    if (!originalWidth || !originalHeight || originalWidth > 12_000 || originalHeight > 12_000 ||
        originalWidth * originalHeight > maxPixels) {
      throw Error('This image has very large dimensions. Crop unused space or export it below 24 megapixels.');
    }
    // Validate pixel bounds before either preview or decode; preserve supported originals byte for byte.
    if (file.size <= uploadLimit) return {file, changed:false, originalSize:file.size};
    const decode = adapters.decode ?? (source => createImageBitmap(source));
    const image = await bounded(Promise.resolve().then(() => decode(file)),25_000,
      'Preparing the screenshot took too long. Your original is unchanged; try a smaller export.', image => image.close?.());
    let canvas;
    try {
      if (!image.width || !image.height || image.width * image.height > maxPixels ||
          !((image.width === originalWidth && image.height === originalHeight) ||
            (image.width === originalHeight && image.height === originalWidth))) throw Error('Unexpected image dimensions. Export this screenshot again.');
      canvas = adapters.canvas?.() ?? document.createElement('canvas');
      const context = canvas.getContext('2d', {alpha:true});
      if (!context) throw Error('Your browser couldn’t prepare this image. Try a smaller JPG or PNG.');
      canvas.width = image.width;
      canvas.height = image.height;
      context.drawImage(image,0,0);
      let transparent = false;
      if (file.type === 'image/png') {
        // Small tiles cap readback memory and retain transparency instead of losing light text on white.
        for (let y = 0; y < image.height && !transparent; y += 256) {
          for (let x = 0; x < image.width && !transparent; x += 256) {
            const pixels = context.getImageData(x,y,Math.min(256,image.width-x),Math.min(256,image.height-y)).data;
            for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 255) { transparent = true; break; }
          }
        }
      }
      const outputType = transparent ? 'image/png' : 'image/jpeg';
      const longest = Math.max(image.width,image.height);
      for (const scale of [1, .85, .72]) {
        // Full resolution first; never reduce large text screenshots to tiny thumbnails.
        if (scale < 1 && longest * scale < 3000) break;
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        context.drawImage(image,0,0,canvas.width,canvas.height);
        for (const quality of (transparent ? [1] : [.96,.90,.84])) {
          const blob = await bounded(new Promise(resolve => canvas.toBlob(resolve,outputType,quality)),10_000,
            'Image preparation timed out. Your original is unchanged; try a smaller export.');
          if (blob?.type === outputType && blob.size > 0 && blob.size <= targetBytes) {
            const name = file.name.replace(/\.[^.]*$/, '') + (transparent ? '-optimized.png' : '-optimized.jpg');
            return {file:new File([blob],name,{type:outputType,lastModified:file.lastModified}), changed:true,
              originalSize:file.size, width:canvas.width, height:canvas.height};
          }
        }
      }
      throw Error('We couldn’t fit this screenshot without reducing clarity too far. Crop unused space or choose a smaller export.');
    } finally {
      image.close?.();
      if (canvas) { canvas.width = 0; canvas.height = 0; }
    }
  }

  window.FourUsFlyers = Object.freeze({inputLimit,uploadLimit,prepareFlyer});
})();
