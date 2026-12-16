"use strict";

const radians = degrees => degrees * Math.PI / 180;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
function rotatePoint(x, y, angle){
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return {x: x*cos - y*sin, y: x*sin + y*cos};
}

function imageBounds(layer){
  const angle = radians(layer.rotation);
  const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
  const w = layer.w*cos + layer.h*sin, h = layer.w*sin + layer.h*cos;
  return {x: layer.x - w/2, y: layer.y - h/2, w, h};
}

function canvas(width, height){
  const result = document.createElement('canvas');
  result.width = width;
  result.height = height;
  return result;
}

function imageRegion(layer){
  return layer.crop || {x: 0, y: 0, w: layer.image.naturalWidth || layer.image.width,
    h: layer.image.naturalHeight || layer.image.height};
}

// x and y are the centre in workpiece millimetres. The crop stays in source pixels.
function drawSource(ctx, layer){
  const crop = imageRegion(layer);
  ctx.save();
  ctx.translate(layer.x, layer.y);
  ctx.rotate(radians(layer.rotation));
  ctx.scale(layer.flipX ? -1 : 1, layer.flipY ? -1 : 1);
  if (crop.circle){
    ctx.beginPath();
    ctx.ellipse(0, 0, layer.w/2, layer.h/2, 0, 0, Math.PI*2);
    ctx.clip();
  }
  ctx.drawImage(layer.image, crop.x, crop.y, crop.w, crop.h,
    -layer.w/2, -layer.h/2, layer.w, layer.h);
  ctx.restore();
}

function rasterImage(layer, region, scale, job, look){
  const w = Math.max(1, Math.round(region.w*scale));
  const h = Math.max(1, Math.round(region.h*scale));
  const source = canvas(w, h);
  const ctx = source.getContext('2d', {willReadFrequently: true});
  ctx.imageSmoothingQuality = 'high';
  const scaleX = w/region.w, scaleY = h/region.h;
  ctx.setTransform(scaleX, 0, 0, scaleY, -region.x*scaleX, -region.y*scaleY);
  drawSource(ctx, layer);
  const {burn, mask} = ditherPixels(ctx.getImageData(0, 0, w, h), layer, scale/(job.dpi/25.4));
  const coverage = look === 'engraved' ? gaussianBlur(Float32Array.from(burn),
    w, h, Math.max(0.7, 0.08*scale)) : burn;
  const material = MATERIALS[job.material];
  const rgb = [1, 3, 5].map(i => parseInt(material.burn.slice(i,i+2),16));
  const output = canvas(w,h);
  const out = output.getContext('2d');
  const pixels = out.createImageData(w,h);
  const data = pixels.data;
  const clear = ctx.createImageData(w,h);
  const alpha = clear.data;
  for (let i = 0, j = 0; i < mask.length; i++, j += 4){
    if (!mask[i]) continue;
    alpha[j+3] = 255;
    if (look === 'black'){
      data[j+3] = burn[i] ? 255 : 0;
    } else if (coverage[i] > 0.02){
      data[j] = rgb[0];
      data[j+1] = rgb[1];
      data[j+2] = rgb[2];
      data[j+3] = Math.pow(Math.min(1, coverage[i]*1.2), 0.85)*material.alpha;
    }
  }
  ctx.putImageData(clear,0,0);
  out.putImageData(pixels,0,0);
  return {mask: source, burn: output};
}

function compositeImage(ctx, raster, box){
  const args = [box.x, box.y, box.w, box.h];
  ctx.globalCompositeOperation = 'destination-out';
  ctx.drawImage(raster.mask, ...args);
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(raster.burn, ...args);
}

const measureContext = canvas(1,1).getContext('2d');
function textLayout(layer, job){
  const family = layer.font.replace(/["\\\n\r]/g, '');
  // Measure at a larger font size to keep millimetre geometry precise.
  const font = `${layer.italic ? 'italic ' : ''}${layer.bold ? 'bold ' : ''}${layer.size*10}px "${family}", Arial, sans-serif`;
  const lines = layer.text.split('\n');
  const step = layer.size*1.25;
  const radius = layer.radius*25.4/job.dpi;
  measureContext.font = font;
  measureContext.textAlign = 'center';
  measureContext.textBaseline = 'middle';
  let halfWidth = 0, halfHeight = (lines.length-1)*step/2;
  for (const [i, line] of lines.entries()){
    const m = measureContext.measureText(line);
    const y = (i-(lines.length-1)/2)*step;
    halfWidth = Math.max(halfWidth, m.width/20, m.actualBoundingBoxLeft/10, m.actualBoundingBoxRight/10);
    halfHeight = Math.max(halfHeight, m.actualBoundingBoxAscent/10-y, m.actualBoundingBoxDescent/10+y);
  }
  return {font, lines, step, radius, w: Math.max(layer.size/2, 2*(halfWidth+radius)),
    h: Math.max(layer.size, 2*(halfHeight+radius))};
}

function drawText(ctx, layer, job, look){
  if (!layer.text.trim()) return;
  const {font, lines, step, radius} = textLayout(layer, job);
  const material = MATERIALS[job.material];
  ctx.save();
  ctx.translate(layer.x, layer.y);
  ctx.rotate(radians(layer.rotation));
  ctx.scale(0.1,0.1);
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = ctx.strokeStyle = '#000';
  if (radius > 0) ctx.lineWidth = radius*20;
  lines.forEach((line, i) => {
    const y = 10*(i-(lines.length-1)/2)*step;
    if (radius > 0) ctx.strokeText(line,0,y);
    ctx.fillText(line,0,y);
  });
  if (layer.mode === 'burn'){
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = look === 'black' ? '#000' :
      material.burn+Math.round(material.alpha).toString(16).padStart(2,'0');
    lines.forEach((line, i) => ctx.fillText(line,0,10*(i-(lines.length-1)/2)*step));
  }
  ctx.restore();
}

function layerBounds(layer, job){
  return imageBounds(layer.type === 'text' ? {...layer, ...textLayout(layer,job)} : layer);
}

function surfaceBounds(layers, job, includeBoard = true){
  if (includeBoard && job.boardOn) return {x: 0, y: 0, w: job.boardW, h: job.boardRound ? job.boardW : job.boardH};
  const boxes = layers.filter(layer => layer.type === 'image' || layer.text.trim()).map(layer => layerBounds(layer,job));
  if (!boxes.length) return {x: 0, y: 0, w: 100, h: 100};
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  const right = Math.max(...boxes.map(b => b.x+b.w)), bottom = Math.max(...boxes.map(b => b.y+b.h));
  return {x, y, w: Math.max(1,right-x), h: Math.max(1,bottom-y)};
}

function clipRound(ctx, w, h){
  ctx.beginPath();
  ctx.ellipse(w/2, h/2, w/2, h/2, 0, 0, Math.PI*2);
  ctx.clip();
}

function paintSurface(out, art, job, {material, transparent = false, round, view}){
  const ctx = out.getContext('2d');
  const {width: w, height: h} = out;
  ctx.clearRect(0,0,w,h);
  if (!transparent){
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,w,h);
  }
  ctx.save();
  if (view) ctx.translate(-view.x,-view.y);
  const fullW = view?.w ?? w, fullH = view?.h ?? h;
  if (round) clipRound(ctx,fullW,fullH);
  if (material) drawMaterialBg(ctx,job.material,fullW,fullH,job.materialLandscape);
  ctx.resetTransform();
  ctx.drawImage(art,0,0);
  ctx.restore();
}
