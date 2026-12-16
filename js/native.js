"use strict";

// The retained artwork uses one bit per output pixel. Work canvases are row
// bands, while diffusion carries the original Float32 lookahead between bands.
const NATIVE_BITMAP_BUDGET = 96*1024*1024;
const NATIVE_BAND_PIXELS = 420000;
const PREPROCESS_PIXELS = 4e6;

function abortNative(signal){
  if (signal?.aborted) throw new DOMException('Rendering cancelled','AbortError');
}

function checkBandCanvas(width,height,test = canvas(1,1)){
  try {
    test.width = width;
    test.height = height;
    const ctx = test.getContext('2d',{willReadFrequently:true});
    ctx.fillRect(width-1,height-1,1,1);
    if (ctx.getImageData(width-1,height-1,1,1).data[3]) return test;
  } catch {}
  throw new Error(`This browser cannot allocate a ${width} × ${height} px render band. Reduce the workpiece width or try a desktop browser.`);
}

function nativeBitmap(surface,dpi){
  const {width,height} = outputSize(surface,dpi);
  const stride = Math.ceil(width/8);
  if (stride*height > NATIVE_BITMAP_BUDGET){
    throw new Error(`${width} × ${height} px at ${dpi} DPI needs more than the 96 MiB packed bitmap budget. Reduce the workpiece dimensions or DPI.`);
  }
  return {surface,dpi,width,height,stride,bits: new Uint8Array(stride*height)};
}

function layerScan(layer,surface,dpi){
  const scale = dpi/25.4;
  const region = exportRegion(layer,surface,scale);
  if (!region) return null;
  const {width,height} = outputSize(region,dpi);
  const blurry = sigma => boxesForGauss(sigma,3).reduce((sum,size) => sum+(size-1)/2,0);
  const unsharp = layer.usRadius > 0 && layer.usAmount > 0 ? blurry(layer.usRadius/2) : 0;
  const sketch = layer.algo === 'sketch' ? blurry(Math.max(2,Math.min(width,height)*0.008)) : 0;
  const halo = unsharp+sketch;
  const workRows = Math.floor(PREPROCESS_PIXELS/width);
  const available = workRows >= height ? height : workRows-2-2*halo;
  if (available < 1){
    throw new Error('These blur settings need an oversized work band. Reduce sharpening radius, choose a simpler algorithm, or lower Engraving DPI.');
  }
  const rows = Math.max(1,Math.min(Math.floor(NATIVE_BAND_PIXELS/width),available));
  return {layer,region,width,height,halo,rows,scale,y:0,
    x0: Math.round((region.x-surface.x)*scale),y0: Math.round((region.y-surface.y)*scale)};
}

function prepareLayerBand(scan,rows){
  const {width,height,halo,scale,region,layer,y} = scan;
  const start = Math.max(0,y-halo);
  const end = Math.min(height,y+rows+2+halo);
  const need = end-start;
  if (scan.canvas?.width !== width){
    scan.canvas = checkBandCanvas(width,Math.min(height,scan.rows+2+2*halo),scan.canvas);
  }
  if (scan.canvas.height !== need) scan.canvas.height = need;
  const ctx = scan.canvas.getContext('2d',{willReadFrequently:true});
  ctx.resetTransform();
  ctx.clearRect(0,0,width,need);
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(scale,0,0,scale,-region.x*scale,-region.y*scale-start);
  drawSource(ctx,layer);
  const {gray,mask} = prepareDither(ctx.getImageData(0,0,width,need),layer,1,height);
  const first = (y-start)*width;
  const last = first+Math.min(rows+2,height-y)*width;
  const samples = gray.subarray(first,last);
  const opacity = mask.subarray(first,last);
  // Diffusion has already modified the first two future rows.
  if (scan.carry) samples.set(scan.carry);
  const burn = ditherRows(samples,width,samples.length/width,opacity,layer.algo,rows,y);
  scan.carry = samples.slice(rows*width);
  scan.y += rows;
  return {burn,mask:opacity};
}

function applyLayerBand(dest,bitmap,scan,band,y0,height){
  const top = scan.y0+scan.y-height;
  const x1 = Math.max(0,scan.x0), x2 = Math.min(bitmap.width,scan.x0+scan.width);
  for (let y = Math.max(y0,top); y < Math.min(y0+dest.length/bitmap.width,top+height); y++){
    let src = (y-top)*scan.width+x1-scan.x0;
    let out = (y-y0)*bitmap.width+x1;
    for (let x = x1; x < x2; x++,src++,out++){
      if (band.mask[src]) dest[out] = band.burn[src]*255;
    }
  }
}

function paintTextBand(dest,bitmap,scratch,layer,job,y,height){
  const {width,surface,dpi} = bitmap, scale = dpi/25.4;
  const ctx = scratch.getContext('2d',{willReadFrequently:true});
  const pixels = ctx.createImageData(width,height);
  for (let n=0;n<dest.length;n++) pixels.data[4*n+3] = dest[n];
  ctx.putImageData(pixels,0,0);
  ctx.setTransform(scale,0,0,scale,-surface.x*scale,-surface.y*scale-y);
  drawText(ctx,layer,job,'black');
  const rgba = ctx.getImageData(0,0,width,height).data;
  for (let n=0;n<dest.length;n++) dest[n] = rgba[4*n+3];
}

async function renderNative(layers,job,{signal,progress} = {}){
  abortNative(signal);
  const bitmap = nativeBitmap(surfaceBounds(layers,job),job.dpi);
  const {width,height,stride} = bitmap;
  // One common band height keeps all layers composited in their original order.
  const scans = layers.map(layer => layer.type === 'image' ? layerScan(layer,bitmap.surface,job.dpi) : null);
  const rows = Math.max(1,Math.min(Math.floor(NATIVE_BAND_PIXELS/width),
    ...scans.filter(Boolean).map(scan => scan.rows)));
  const text = layers.some(layer => layer.type === 'text') ? checkBandCanvas(width,rows) : null;
  const round = job.boardOn && job.boardRound;
  let sourceCanvas;
  if (progress) progress(0);
  for (let y = 0; y < height; y += rows){
    abortNative(signal);
    const count = Math.min(rows,height-y);
    const dest = new Uint8Array(width*count);
    for (let i=0;i<layers.length;i++){
      const scan = scans[i];
      if (!scan){
        if (layers[i].type === 'text') paintTextBand(dest,bitmap,text,layers[i],job,y,count);
        continue;
      }
      // Start at the first aligned source row, including an off-workpiece
      // margin. Ordered matrices and serpentine parity stay layer-relative.
      while (scan.y < scan.height && scan.y0+scan.y < y+count){
        abortNative(signal);
        const n = Math.min(rows,scan.height-scan.y,y+count-scan.y0-scan.y);
        scan.canvas = sourceCanvas;
        const band = prepareLayerBand(scan,n);
        sourceCanvas = scan.canvas;
        scan.canvas = null;
        applyLayerBand(dest,bitmap,scan,band,y,n);
        if (scan.y0+scan.y <= y) await nextTask();
      }
    }
    for (let dy=0;dy<count;dy++){
      const offset = (y+dy)*stride;
      const edge = round ? Math.sqrt(Math.max(0,1-((2*(y+dy+0.5)/height)-1)**2)) : 1;
      const first = round ? Math.max(0,Math.ceil(width*(1-edge)/2-0.5)) : 0;
      const end = width-first;
      for (let x=first;x<end;x++){
        if (dest[dy*width+x] >= 128) bitmap.bits[offset+(x>>3)] |= 128>>(x&7);
      }
    }
    if (progress) progress((y+count)/height);
    await nextTask();
  }
  abortNative(signal);
  return bitmap;
}

function nativeDot(bitmap,x,y){
  return (bitmap.bits[y*bitmap.stride+(x>>3)] >> (7-(x&7)))&1;
}

function pngChunk(type,data){
  const bytes = new Uint8Array(data.length+12);
  const header = new DataView(bytes.buffer);
  header.setUint32(0,data.length);
  bytes.set(type.split('').map(char => char.charCodeAt(0)),4);
  bytes.set(data,8);
  header.setUint32(bytes.length-4,crc32(bytes.subarray(4,bytes.length-4)));
  return bytes;
}

async function encodeNativePng(bitmap,transparent,signal){
  if (typeof CompressionStream !== 'function'){
    throw new Error('Streaming PNG encoding is unavailable in this browser. Open the editor in a current desktop browser.');
  }
  const {width,height,stride,bits,dpi} = bitmap;
  const ihdr = new Uint8Array(13), hdr = new DataView(ihdr.buffer);
  hdr.setUint32(0,width);
  hdr.setUint32(4,height);
  ihdr[8] = transparent ? 8 : 1;
  ihdr[9] = transparent ? 4 : 0; // grayscale with alpha, or 1-bit grayscale
  const density = new Uint8Array(9), phys = new DataView(density.buffer);
  phys.setUint32(0,Math.round(dpi/0.0254));
  phys.setUint32(4,Math.round(dpi/0.0254));
  density[8] = 1;
  const parts = [Uint8Array.of(137,80,78,71,13,10,26,10),pngChunk('IHDR',ihdr),pngChunk('pHYs',density)];
  let y = 0, batches = 0;
  const rowBytes = (transparent ? width*2 : stride)+1;
  const source = new ReadableStream({
    async pull(controller){
      if (++batches%4 === 0) await nextTask();
      abortNative(signal);
      if (y >= height){ controller.close(); return; }
      const rows = Math.min(height-y,Math.max(1,Math.floor(256e3/rowBytes)));
      const data = new Uint8Array(rows*rowBytes);
      for (let row=0;row<rows;row++,y++){
        const offset = row*rowBytes+1; // PNG filter None
        if (transparent){
          for (let x=0;x<width;x++) data[offset+2*x+1] = nativeDot(bitmap,x,y)*255;
        } else {
          for (let i=0;i<stride;i++) data[offset+i] = ~bits[y*stride+i];
        }
      }
      controller.enqueue(data);
    }
  });
  const reader = source.pipeThrough(new CompressionStream('deflate')).getReader();
  try {
    for (;;){
      abortNative(signal);
      const {done,value} = await reader.read();
      if (done) break;
      parts.push(pngChunk('IDAT',value));
    }
  } catch (error){
    await reader.cancel().catch(() => {});
    throw error;
  }
  parts.push(pngChunk('IEND',new Uint8Array(0)));
  return new Blob(parts,{type:'image/png'});
}

function paintNativeDots(ctx,bitmap,job,look,dots,view){
  const {width,height} = view;
  const image = ctx.createImageData(width,height);
  const tint = MATERIALS[job.material];
  const rgb = [1,3,5].map(i => parseInt(tint.burn.slice(i,i+2),16));
  const sx = bitmap.width*view.w/width, sy = bitmap.height*view.h/height;
  const x0 = bitmap.width*view.x, y0 = bitmap.height*view.y;
  const smooth = look === 'engraved' && !dots;
  // Sample pixel coverage when fitted. At native zoom use nearest sampling for
  // Show dots so individual physical burn pixels can be inspected.
  const windowX = Math.max(sx,smooth ? 0.16*bitmap.dpi/25.4 : 1);
  const windowY = Math.max(sy,smooth ? 0.16*bitmap.dpi/25.4 : 1);
  const nx = Math.min(4,Math.ceil(windowX)), ny = Math.min(4,Math.ceil(windowY));
  const xs = new Int32Array(width*nx), ys = new Int32Array(height*ny);
  for (let x=0;x<width;x++){
    for (let i=0;i<nx;i++) xs[x*nx+i]=Math.max(0,Math.min(bitmap.width-1,
      Math.floor(x0+(x+0.5)*sx+((i+0.5)/nx-0.5)*windowX+1e-8)));
  }
  for (let y=0;y<height;y++){
    for (let i=0;i<ny;i++) ys[y*ny+i]=bitmap.stride*Math.max(0,Math.min(bitmap.height-1,
      Math.floor(y0+(y+0.5)*sy+((i+0.5)/ny-0.5)*windowY+1e-8)));
  }
  const alpha = look === 'black' ? 255 : tint.alpha;
  const colors = look === 'black' ? [0,0,0] : rgb;
  const out = image.data, bits = bitmap.bits;
  for (let y=0,j=0;y<height;y++){
    for (let x=0;x<width;x++,j+=4){
      let burn = 0;
      for (let k=0;k<ny;k++){
        const row = ys[y*ny+k];
        for (let i=0;i<nx;i++){
          const at = xs[x*nx+i];
          burn += (bits[row+(at>>3)] >> (7-(at&7)))&1;
        }
      }
      if (!burn) continue;
      out[j] = colors[0];
      out[j+1] = colors[1];
      out[j+2] = colors[2];
      const coverage = burn/(nx*ny);
      out[j+3] = alpha*(smooth ? Math.pow(Math.min(1,coverage*1.2),0.85) : coverage);
    }
  }
  ctx.putImageData(image,0,0);
}

async function encodeLargeMockup(bitmap,job,dpi,size,{signal,progress}){
  const {width,height} = size;
  if (width > 65535 || height > 65535){
    throw new Error('JPEG supports at most 65,535 pixels per side. Lower Mockup DPI, or use the engraving PNG.');
  }
  let out;
  try { out = checkBandCanvas(width,height); }
  catch { throw new Error(`This browser cannot allocate a ${width} × ${height} JPEG. Lower Mockup DPI, or use the engraving PNG.`); }
  const ctx = out.getContext('2d');
  const round = job.boardOn && job.boardRound;
  if (round){
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,width,height);
    clipRound(ctx,width,height);
  }
  drawMaterialBg(ctx,job.material,width,height,job.materialLandscape);
  const rows = Math.max(1,Math.floor(NATIVE_BAND_PIXELS/width));
  const strip = checkBandCanvas(width,Math.min(rows,height));
  const paint = strip.getContext('2d',{willReadFrequently:true});
  for (let y=0;y<height;y+=rows){
    abortNative(signal);
    const count = Math.min(rows,height-y);
    paintNativeDots(paint,bitmap,job,'engraved',false,{x:0,y:y/height,w:1,h:count/height,width,height:count});
    ctx.drawImage(strip,0,0,width,count,0,y,width,count);
    if (progress) progress((y+count)/height);
    await nextTask();
  }
  abortNative(signal);
  const jpeg = await new Promise(resolve => out.toBlob(resolve,'image/jpeg',0.92));
  out.width = 1;
  if (!jpeg) throw new Error('The browser could not encode this JPEG. Lower Mockup DPI or use the engraving PNG.');
  return new Blob([setJpegDpi(new Uint8Array(await jpeg.arrayBuffer()),dpi)],{type:'image/jpeg'});
}
