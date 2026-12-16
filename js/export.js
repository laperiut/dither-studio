"use strict";

const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

function outputSize(surface, dpi){
  return {width: Math.max(1, Math.round(surface.w*dpi/25.4)),
    height: Math.max(1, Math.round(surface.h*dpi/25.4))};
}

function setJpegDpi(jpeg, dpi){
  // Update the encoder's JFIF record, or add one immediately after SOI.
  for (let i = 2; i+18 <= jpeg.length && jpeg[i] === 255;){
    const marker = jpeg[i+1];
    if (marker === 0xda || marker === 0xd9) break;
    const length = (jpeg[i+2]<<8) | jpeg[i+3];
    if (length < 2) break;
    if (marker === 0xe0 && length >= 16 &&
        jpeg[i+4] === 74 && jpeg[i+5] === 70 && jpeg[i+6] === 73 &&
        jpeg[i+7] === 70 && jpeg[i+8] === 0){
      const record = new DataView(jpeg.buffer, jpeg.byteOffset+i);
      record.setUint8(11,1);
      record.setUint16(12,dpi);
      record.setUint16(14,dpi);
      return jpeg;
    }
    i += length+2;
  }
  const record = Uint8Array.of(255,224,0,16,74,70,73,70,0,1,1,1,dpi>>8,dpi&255,dpi>>8,dpi&255,0,0);
  const out = new Uint8Array(jpeg.length+record.length);
  out.set(jpeg.subarray(0,2));
  out.set(record,2);
  out.set(jpeg.subarray(2),2+record.length);
  return out;
}

function exportRegion(layer, surface, scale){
  // Include a margin so blur and error diffusion have source data near the edges.
  const bounds = imageBounds(layer);
  const margin = 64/scale;
  const left = Math.max(bounds.x, surface.x-margin), top = Math.max(bounds.y, surface.y-margin);
  const right = Math.min(bounds.x+bounds.w, surface.x+surface.w+margin);
  const bottom = Math.min(bounds.y+bounds.h, surface.y+surface.h+margin);
  if (left >= right || top >= bottom) return null;
  // Align the render to the output coordinate system for binary PNG placement.
  const x = Math.floor((left-surface.x)*scale)/scale+surface.x;
  const y = Math.floor((top-surface.y)*scale)/scale+surface.y;
  return {x, y, w: Math.ceil((right-x)*scale)/scale, h: Math.ceil((bottom-y)*scale)/scale};
}

async function renderDownload(layers,job,dpi,mockup,options = {}){
  const surface = surfaceBounds(layers,job);
  const {width,height} = outputSize(surface,dpi);
  const size = `${Number(surface.w.toFixed(2))}x${Number(surface.h.toFixed(2))}mm`;
  const prefix = mockup ? `mockup_${job.material}` : 'engraving';
  const filename = `${prefix}_${size}_${dpi}dpi.${mockup ? 'jpg' : 'png'}`;
  if (!mockup || width*height > 12e6 || width > 8192 || height > 8192){
    const sampleDpi = mockup ? Math.min(dpi,job.dpi) : dpi;
    const bitmap = options.bitmap?.dpi === sampleDpi ? options.bitmap :
      await renderNative(layers,{...job,dpi:sampleDpi},options);
    const blob = mockup ? await encodeLargeMockup(bitmap,job,dpi,{width,height},options) :
      await encodeNativePng(bitmap,job.exportAlpha,options.signal);
    return {blob,filename};
  }
  const art = canvas(width,height);
  const ctx = art.getContext('2d');
  const scale = dpi/25.4;
  const rasterScale = Math.min(dpi,job.dpi)/25.4;
  const look = 'engraved';
  ctx.setTransform(scale,0,0,scale,-surface.x*scale,-surface.y*scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  for (const layer of layers){
    await nextTask();
    abortNative(options.signal);
    if (layer.type === 'text'){
      drawText(ctx,layer,job,look);
      continue;
    }
    const region = exportRegion(layer,surface,rasterScale);
    if (!region) continue;
    const raster = rasterImage(layer,region,rasterScale,job,look);
    compositeImage(ctx,raster,region);
    raster.mask.width = raster.burn.width = 1;
  }

  const out = canvas(width,height);
  paintSurface(out,art,job,{material:true,round:job.boardOn && job.boardRound});
  art.width = 1;
  const type = 'image/jpeg';
  const blob = await new Promise(resolve => out.toBlob(resolve,type,0.92));
  out.width = 1;
  if (!blob) throw new Error('The browser could not encode the mockup. Lower Mockup DPI or use the engraving PNG.');
  const encoded = setJpegDpi(new Uint8Array(await blob.arrayBuffer()),dpi);
  return {blob:new Blob([encoded],{type}),filename};
}
/* PNG chunk checksums */
let crcTable = null;
function crc32(bytes){
  if (!crcTable){
    crcTable = new Uint32Array(256);
    for (let n=0;n<256;n++){
      let c=n;
      for (let k=0;k<8;k++) c = (c&1) ? 0xEDB88320 ^ (c>>>1) : c>>>1;
      crcTable[n]=c>>>0;
    }
  }
  let crc = 0xFFFFFFFF;
  for (let i=0;i<bytes.length;i++)
    crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc>>>8);
  return (crc ^ 0xFFFFFFFF)>>>0;
}
