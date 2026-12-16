"use strict";

const $ = id => document.getElementById(id);
const state = {layers: [], selected: null, drag: null, guides: [], hasShownBoard: false,
  grid: {on: false, snap: false, step: 10, x: 0, y: 0, positioned: false}};
const params = {
  material: 'mdf', previewMat: true, materialLandscape: false, dpi: 254, zoom: 'fit',
  boardOn: false, boardW: 300, boardH: 200, boardRound: false, boardPreview: false,
  engrave: false, exportAlpha: false,
};
const defaultEdits = {algo: 'jarvis', brightness: 0, contrast: 0, gamma: 1, usRadius: 0, usAmount: 0};
const cropUI = {layer: null, rect: null, scale: 1, drag: null};
const stage = $('stage'), wrap = $('boardWrap'), preview = $('previewCanvas'), overlay = $('editCanvas');
const previewArt = canvas(1,1);
const imageCache = new WeakMap();
const miniatureArt = canvas(1,1);
const sourceIds = new WeakMap();
let sourceId = 0;
let nativePreview;
let nativeTask;
let nativeFailure;
let nativeTimer;
let showDots = false;
const currentImage = () => state.selected?.type === 'image' ? state.selected : null;
const currentText = () => state.selected?.type === 'text' ? state.selected : null;
const round1 = n => Math.round(n*10)/10;
const display = (id, value) => { $(id).value = Number(value.toFixed(3)); };
const guidePadding = 40;
const corners = [[-1,-1],[1,-1],[1,1],[-1,1]];
const artwork = () => surfaceBounds(state.layers,params);
const canEdit = () => !cropUI.layer && !(params.boardOn && params.boardPreview);
let viewport = null;
let frame = 0;

function requestPreview(){
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;
    drawPreview();
  });
}

function dimensions(){
  const surface = state.drag?.surface || artwork();
  const nativeScale = params.dpi/25.4;
  const fit = Math.max(0.01, Math.min((stage.clientWidth-80)/surface.w,(stage.clientHeight-80)/surface.h,nativeScale));
  const scale = params.zoom === 'fit' ? fit : Math.min(params.zoom*nativeScale, 1e6/Math.max(surface.w,surface.h));
  return {surface, scale, width: Math.max(1,Math.round(surface.w*scale)), height: Math.max(1,Math.round(surface.h*scale))};
}

function resizeCanvas(el,w,h){
  if (el.width !== w) el.width = w;
  if (el.height !== h) el.height = h;
}

function previewImage(ctx,layer,scale,look){
  const region = {x: -layer.w/2, y: -layer.h/2, w: layer.w, h: layer.h};
  const rasterScale = Math.min(scale, params.dpi/25.4, 1150/Math.max(layer.w,layer.h));
  const key = [Math.round(layer.w*rasterScale),Math.round(layer.h*rasterScale),layer.w,layer.h,
    layer.brightness,layer.contrast,layer.gamma,layer.usRadius,layer.usAmount,layer.algo,
    layer.invert, params.material, params.dpi,look].join(':');
  let cache = imageCache.get(layer);
  if (!cache || ((cache.key !== key || cache.crop !== layer.crop) && state.drag?.kind !== 'resize')){
    const local = {...layer,x: 0,y: 0,rotation: 0,flipX: false,flipY: false};
    cache = {key, crop: layer.crop, raster: rasterImage(local,region,rasterScale,params,look)};
    imageCache.set(layer,cache);
  }
  ctx.save();
  ctx.translate(layer.x,layer.y);
  ctx.rotate(radians(layer.rotation));
  ctx.scale(layer.flipX ? -1 : 1,layer.flipY ? -1 : 1);
  compositeImage(ctx,cache.raster,region);
  ctx.restore();
}

function currentLook(){
  return params.previewMat ? (params.engrave || (params.boardOn && params.boardPreview) ? 'engraved' : 'material') : 'black';
}

function currentNativeKey(){
  return JSON.stringify([params.dpi,params.boardOn,params.boardW,params.boardH,params.boardRound,
    state.layers.map(layer => {
      if (layer.type !== 'image') return layer;
      if (!sourceIds.has(layer.image)) sourceIds.set(layer.image,++sourceId);
      return {...layer,image: sourceIds.get(layer.image)};
    })]);
}

function syncNativePreview(){
  const status = $('previewStatus');
  $('previewDots').hidden = !state.layers.length;
  $('cancelPreview').hidden = !nativeTask || nativeTask.controller.signal.aborted;
  if (!state.layers.length){
    clearTimeout(nativeTimer);
    nativeTask?.controller.abort();
    nativePreview = null;
    status.textContent = '';
    return;
  }
  const key = currentNativeKey();
  if (nativePreview?.key !== key) nativePreview = null;
  $('retryPreview').hidden = nativeFailure?.key !== key;
  if (nativeTask && nativeTask.key !== key) nativeTask.controller.abort();
  const update = message => { if (status.textContent !== message) status.textContent = message; };
  if (nativePreview?.key === key){
    const {width,height,dpi} = nativePreview.bitmap;
    update(`${dpi} DPI · ${width} × ${height} native px`);
    return;
  }
  if (nativeFailure?.key === key){ update(nativeFailure.message+' · draft shown'); return; }
  if (nativeTask?.key === key || exporting) return;
  clearTimeout(nativeTimer);
  update(`Preparing ${params.dpi} DPI · draft shown`);
  nativeTimer = setTimeout(async () => {
    if (nativeTask || exporting || state.drag || cropUI.layer || key !== currentNativeKey()) return;
    const controller = new AbortController();
    nativeTask = {key,controller};
    $('cancelPreview').hidden = false;
    const layers = state.layers.map(layer => ({...layer}));
    try {
      const bitmap = await renderNative(layers,{...params},{
        signal: controller.signal,
        progress: value => update(`Rendering ${params.dpi} DPI · ${Math.floor(value*20)*5}% · draft shown`)
      });
      if (key === currentNativeKey()) nativePreview = {key,bitmap};
    } catch (error){
      if (error.name !== 'AbortError') nativeFailure = {key,message:error.message};
    } finally {
      nativeTask = null;
      requestPreview();
    }
  },100);
}

function paintPreviewRegion(target, art, region, bufferWidth, bufferHeight){
  const {surface,width,height} = viewport;
  resizeCanvas(target,bufferWidth,bufferHeight);
  resizeCanvas(art,bufferWidth,bufferHeight);
  const densityX = bufferWidth/region.w, densityY = bufferHeight/region.h;
  const scaleX = width*densityX/surface.w, scaleY = height*densityY/surface.h;
  const ctx = art.getContext('2d');
  ctx.resetTransform();
  ctx.clearRect(0,0,bufferWidth,bufferHeight);
  ctx.setTransform(scaleX,0,0,scaleY,-surface.x*scaleX-region.x*densityX,-surface.y*scaleY-region.y*densityY);
  const look = currentLook();
  const ready = nativePreview?.key === currentNativeKey();
  if (ready){
    paintNativeDots(ctx,nativePreview.bitmap,params,look,showDots,{
      x: region.x/width,y: region.y/height,w: region.w/width,h: region.h/height,
      width: bufferWidth,height: bufferHeight
    });
  } else {
    ctx.imageSmoothingEnabled = look === 'engraved' || viewport.scale < params.dpi/25.4;
    ctx.imageSmoothingQuality = 'high';
    for (const layer of state.layers){
      if (layer.type === 'image') previewImage(ctx,layer,Math.min(viewport.scale,scaleX),look);
      else drawText(ctx,layer,params,look);
    }
  }
  paintSurface(target,art,params,{material: params.previewMat,
    transparent: params.boardOn && params.boardRound, round: params.boardOn && params.boardRound,
    view: {x: region.x*densityX,y: region.y*densityY,w: width*densityX,h: height*densityY}});
}

function drawViewport(){
  if (!viewport || cropUI.layer) return;
  const {width,height} = viewport;
  const board = wrap.getBoundingClientRect(), visible = stage.getBoundingClientRect();
  // A viewport canvas keeps native dots inspectable without allocating a zoomed full workpiece.
  const margin = 64;
  const x = clamp(Math.floor(visible.left-board.left-margin),0,width-1);
  const y = clamp(Math.floor(visible.top-board.top-margin),0,height-1);
  const w = clamp(Math.ceil(visible.left+stage.clientWidth-board.left+margin),x+1,width)-x;
  const h = clamp(Math.ceil(visible.top+stage.clientHeight-board.top+margin),y+1,height)-y;
  const density = Math.min(globalThis.devicePixelRatio || 1,2,Math.sqrt(3e6/(w*h)),4096/Math.max(w,h));
  preview.style.left = x+'px';
  preview.style.top = y+'px';
  preview.style.width = w+'px';
  preview.style.height = h+'px';
  paintPreviewRegion(preview,previewArt,{x,y,w,h},
    Math.max(1,Math.round(w*density)),Math.max(1,Math.round(h*density)));
}

function drawPreview(){
  if (cropUI.layer) return;
  const show = !!state.layers.length || params.boardOn || state.grid.on || !!state.guides.length;
  wrap.hidden = !show;
  $('dropMsg').hidden = show;
  syncNativePreview();
  if (!show){ viewport = null; updateMinimap(); return; }
  viewport = dimensions();
  const {width,height} = viewport;
  wrap.style.width = width+'px';
  wrap.style.height = height+'px';
  drawViewport();
  drawOverlay();
  updateMinimap(true);
}

function screenPoint(point){
  const {surface,width,height} = viewport;
  return {x: (point.x-surface.x)*width/surface.w+guidePadding,
    y: (point.y-surface.y)*height/surface.h+guidePadding};
}

function pointerPoint(event){
  const rect = wrap.getBoundingClientRect();
  const {surface} = viewport;
  return {x: surface.x+(event.clientX-rect.left)*surface.w/rect.width,
    y: surface.y+(event.clientY-rect.top)*surface.h/rect.height};
}

function offsetPoint(layer,x,y){
  const vector = rotatePoint(x,y,radians(layer.rotation));
  return {x: layer.x+vector.x, y: layer.y+vector.y};
}

function selectionGeometry(layer){
  const {w,h} = layer.type === 'image' ? layer : textLayout(layer,params);
  const points = corners.map(([x,y]) => screenPoint(offsetPoint(layer,x*w/2,y*h/2)));
  const top = screenPoint(offsetPoint(layer,0,-h/2));
  const angle = radians(layer.rotation);
  const rotation = {x: top.x+Math.sin(angle)*27,y: top.y-Math.cos(angle)*27};
  return {points, top, rotation};
}

function drawOverlay(){
  if (!viewport) return;
  const {surface,width,height} = viewport;
  const fullW = width+2*guidePadding, fullH = height+2*guidePadding;
  overlay.style.width = fullW+'px';
  overlay.style.height = fullH+'px';
  const k = Math.min(1,2200/Math.max(fullW,fullH));
  resizeCanvas(overlay,Math.max(1,Math.round(fullW*k)),Math.max(1,Math.round(fullH*k)));
  const ctx = overlay.getContext('2d');
  ctx.resetTransform();
  ctx.clearRect(0,0,overlay.width,overlay.height);
  if (!canEdit()) return;
  ctx.setTransform(overlay.width/fullW,0,0,overlay.height/fullH,0,0);
  const origin = screenPoint(surface);
  const line = (axis, value) => {
    const p = screenPoint({x: value,y: value});
    if (axis === 'x'){
      ctx.moveTo(p.x,origin.y);
      ctx.lineTo(p.x,origin.y+height);
    } else {
      ctx.moveTo(origin.x,p.y);
      ctx.lineTo(origin.x+width,p.y);
    }
  };
  const grid = state.grid;
  if (grid.on){
    ctx.save();
    ctx.beginPath();
    ctx.rect(origin.x,origin.y,width,height);
    ctx.clip();
    ctx.beginPath();
    for (const [axis,length] of [['x',surface.w],['y',surface.h]]){
      const step = grid.step*Math.max(1,Math.ceil(length/grid.step/300));
      const start = surface[axis];
      for (let n = grid[axis]+Math.ceil((start-grid[axis])/step)*step; n <= start+length; n += step) line(axis,n);
    }
    ctx.strokeStyle = '#56d6ee70';
    ctx.stroke();
    ctx.restore();
    const grip = gridGrip();
    ctx.fillStyle = '#56d6ee';
    ctx.fillRect(grip.x-6,grip.y-6,12,12);
    ctx.strokeStyle = '#17253a';
    ctx.strokeRect(grip.x-6,grip.y-6,12,12);
  }
  ctx.beginPath();
  for (const guide of state.guides) line(guide.axis,guide.value);
  ctx.strokeStyle = '#f5c650';
  ctx.stroke();
  if (!state.selected) return;
  const {points,top,rotation} = selectionGeometry(state.selected);
  ctx.strokeStyle = '#67baff';
  ctx.fillStyle = '#f4fbff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  points.forEach(point => ctx.lineTo(point.x,point.y));
  ctx.closePath();
  ctx.stroke();
  if (state.selected.type !== 'image') return;
  ctx.beginPath();
  ctx.moveTo(top.x,top.y);
  ctx.lineTo(rotation.x,rotation.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(rotation.x,rotation.y,5,0,Math.PI*2);
  ctx.fill();
  ctx.stroke();
  for (const point of points){
    ctx.fillRect(point.x-4,point.y-4,8,8);
    ctx.strokeRect(point.x-4,point.y-4,8,8);
  }
}

function gridGrip(){
  const {surface,width,height} = viewport;
  const wrapStep = (value,start) => ((value-start)%state.grid.step+state.grid.step)%state.grid.step;
  const p = screenPoint({x: surface.x+wrapStep(state.grid.x,surface.x),y: surface.y+wrapStep(state.grid.y,surface.y)});
  return {x: clamp(p.x,guidePadding,guidePadding+width),y: clamp(p.y,guidePadding,guidePadding+height)};
}

function setZoom(value){
  params.zoom = value;
  const custom = $('zoomCustom');
  const fixed = ['fit','0.25','0.5','1','2','4'];
  custom.hidden = fixed.includes(String(value));
  if (!custom.hidden){
    custom.value = String(value);
    custom.textContent = Math.round(value*100)+'%';
  }
  $('zoom').value = String(value);
  drawPreview();
}

function updateMinimap(redraw = false){
  const mini = $('minimap'), map = $('minimapCanvas'), box = $('minimapBox');
  const visible = viewport && !cropUI.layer &&
    (viewport.width+2*guidePadding > stage.clientWidth || viewport.height+2*guidePadding > stage.clientHeight);
  mini.hidden = !visible;
  if (!visible) return;
  const {width,height} = viewport;
  const scale = Math.min(160,stage.clientWidth*0.28)/Math.max(width,height);
  const w = Math.max(1,Math.round(width*scale)), h = Math.max(1,Math.round(height*scale));
  if (redraw || map.width !== w || map.height !== h){
    paintPreviewRegion(map,miniatureArt,{x:0,y:0,w:width,h:height},w,h);
  }
  const left = clamp(stage.scrollLeft-wrap.offsetLeft,0,width);
  const top = clamp(stage.scrollTop-wrap.offsetTop,0,height);
  box.style.left = 4+left*w/width+'px';
  box.style.top = 4+top*h/height+'px';
  box.style.width = clamp(stage.scrollLeft+stage.clientWidth-wrap.offsetLeft-left,0,width-left)*w/width+'px';
  box.style.height = clamp(stage.scrollTop+stage.clientHeight-wrap.offsetTop-top,0,height-top)*h/height+'px';
}

let scrollFrame = 0;
stage.addEventListener('scroll', () => {
  updateMinimap();
  if (!scrollFrame) scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    drawViewport();
  });
});
stage.addEventListener('wheel', event => {
  if (!viewport || cropUI.layer) return;
  event.preventDefault();
  const point = pointerPoint(event);
  const value = viewport.scale/(params.dpi/25.4)*(event.deltaY < 0 ? 1.25 : 0.8);
  setZoom(Number(clamp(value,0.01,8).toFixed(3)));
  const after = wrap.getBoundingClientRect();
  const {surface,width,height} = viewport;
  stage.scrollLeft += after.left+(point.x-surface.x)*width/surface.w-event.clientX;
  stage.scrollTop += after.top+(point.y-surface.y)*height/surface.h-event.clientY;
}, {passive: false});

function miniJump(event){
  const rect = $('minimapCanvas').getBoundingClientRect();
  stage.scrollLeft = wrap.offsetLeft+(event.clientX-rect.left)*viewport.width/rect.width-stage.clientWidth/2;
  stage.scrollTop = wrap.offsetTop+(event.clientY-rect.top)*viewport.height/rect.height-stage.clientHeight/2;
}
$('minimap').onpointerdown = event => {
  event.currentTarget.setPointerCapture(event.pointerId);
  miniJump(event);
};
$('minimap').onpointermove = event => {
  if (event.currentTarget.hasPointerCapture(event.pointerId)) miniJump(event);
};

function hitLayer(point){
  return state.layers.findLast(layer => {
    const {w,h} = layer.type === 'image' ? layer : textLayout(layer,params);
    const p = rotatePoint(point.x-layer.x,point.y-layer.y,-radians(layer.rotation));
    if (layer.crop?.circle) return (2*p.x/w)**2+(2*p.y/h)**2 <= 1;
    return Math.abs(p.x) <= w/2 && Math.abs(p.y) <= h/2;
  });
}

function targetAt(point){
  const screen = screenPoint(point);
  const near = p => Math.hypot(p.x-screen.x,p.y-screen.y) < 10;
  const image = currentImage();
  if (image){
    const geometry = selectionGeometry(image);
    if (near(geometry.rotation)) return {kind: 'rotate',layer: image};
    const index = geometry.points.findIndex(near);
    if (index >= 0) return {kind: 'resize',layer: image,index};
  }
  if (state.grid.on && near(gridGrip())) return {kind: 'grid'};
  const {surface,width,height} = viewport;
  for (const guide of state.guides){
    const p = screenPoint({x: guide.value,y: guide.value});
    const onVertical = guide.axis === 'x' && Math.abs(p.x-screen.x) < 7 &&
      screen.y >= guidePadding && screen.y <= guidePadding+height;
    const onHorizontal = guide.axis === 'y' && Math.abs(p.y-screen.y) < 7 &&
      screen.x >= guidePadding && screen.x <= guidePadding+width;
    if (onVertical || onHorizontal){
      return {kind: 'guide',guide};
    }
  }
  const {x,y,w,h} = surface;
  const layer = point.x >= x && point.y >= y && point.x <= x+w && point.y <= y+h && hitLayer(point);
  return layer ? {kind: 'move',layer} : null;
}

function snap(value,axis){
  if (!state.grid.snap) return value;
  const {surface,width,height} = viewport;
  let distance = 7*(axis === 'x' ? surface.w/width : surface.h/height);
  let result = value;
  const candidates = state.guides.filter(g => g.axis === axis).map(g => g.value);
  if (state.grid.on){
    const origin = state.grid[axis], step = state.grid.step;
    candidates.push(origin+Math.round((value-origin)/step)*step);
  }
  for (const candidate of candidates){
    const gap = Math.abs(candidate-value);
    if (gap > distance) continue;
    result = candidate;
    distance = gap;
  }
  return result;
}

function pointerAngle(origin,point){
  return Math.atan2(point.y-origin.y,point.x-origin.x)*180/Math.PI;
}

overlay.onpointerdown = event => {
  if (event.button !== 0 || !viewport || !canEdit() || state.drag) return;
  const point = pointerPoint(event);
  const hit = targetAt(point);
  if (!hit){ selectLayer(null); return; }
  const {kind,layer,index} = hit;
  const start = layer ? {...layer} : {x: state.grid.x,y: state.grid.y};
  const drag = {kind, layer, start, point, surface: viewport.surface, guide: hit.guide, pointer: event.pointerId};
  if (kind === 'resize'){
    const [sx,sy] = corners[index];
    drag.sx = sx;
    drag.sy = sy;
    drag.anchor = offsetPoint(layer,-sx*layer.w/2,-sy*layer.h/2);
    drag.corner = offsetPoint(layer,sx*layer.w/2,sy*layer.h/2);
  }
  if (layer) selectLayer(layer);
  state.drag = drag;
  overlay.setPointerCapture(event.pointerId);
  event.preventDefault();
};

overlay.onpointermove = event => {
  if (!viewport || !canEdit()) return;
  const point = pointerPoint(event);
  const drag = state.drag;
  if (!drag){
    const hit = targetAt(point);
    const cursors = {resize: 'nwse-resize',rotate: 'grab',grid: 'move',move: 'move'};
    overlay.style.cursor = hit?.kind === 'guide' ? (hit.guide.axis === 'x' ? 'ew-resize' : 'ns-resize') : cursors[hit?.kind] || '';
    return;
  }
  if (event.pointerId !== drag.pointer) return;
  const {kind,layer,start} = drag;
  const dx = point.x-drag.point.x, dy = point.y-drag.point.y;
  if (kind === 'grid'){
    state.grid.x = start.x+dx;
    state.grid.y = start.y+dy;
    drawOverlay();
    return;
  }
  if (kind === 'guide'){
    drag.guide.value = point[drag.guide.axis];
    drawOverlay();
    return;
  }
  if (kind === 'move'){
    layer.x = snap(start.x+dx,'x');
    layer.y = snap(start.y+dy,'y');
  } else if (kind === 'rotate'){
    const angle = start.rotation+pointerAngle(start,point)-pointerAngle(start,drag.point);
    layer.rotation = ((event.shiftKey ? Math.round(angle/15)*15 : angle)+540)%360-180;
  } else if (kind === 'resize'){
    const {corner,anchor,sx,sy} = drag;
    const angle = radians(start.rotation);
    const local = rotatePoint(snap(corner.x+dx,'x')-anchor.x,snap(corner.y+dy,'y')-anchor.y,-angle);
    if (layer.lockAspect || event.shiftKey){
      const factor = (sx*local.x*start.w+sy*local.y*start.h)/(start.w**2+start.h**2);
      const ratio = clamp(factor,1/Math.min(start.w,start.h),2000/Math.max(start.w,start.h));
      layer.w = start.w*ratio;
      layer.h = start.h*ratio;
    } else {
      layer.w = clamp(sx*local.x,1,2000);
      layer.h = clamp(sy*local.y,1,2000);
    }
    const centre = rotatePoint(sx*layer.w/2,sy*layer.h/2,angle);
    layer.x = anchor.x+centre.x;
    layer.y = anchor.y+centre.y;
  }
  syncGeometry();
  requestPreview();
};

function endDrag(event){
  const drag = state.drag;
  if (!drag || event.pointerId !== drag.pointer) return;
  state.drag = null;
  if (drag.guide){
    const {axis,value} = drag.guide;
    const edge = drag.surface[axis];
    const size = axis === 'x' ? drag.surface.w : drag.surface.h;
    if (value < edge || value > edge+size) state.guides = state.guides.filter(g => g !== drag.guide);
  }
  updateInfo();
  requestPreview();
}

overlay.onpointerup = overlay.onpointercancel = overlay.onlostpointercapture = endDrag;

let pan = null;
stage.addEventListener('pointerdown',event => {
  if (event.button !== 1 || cropUI.layer) return;
  event.preventDefault();
  pan = {id: event.pointerId,x: event.clientX,y: event.clientY,left: stage.scrollLeft,top: stage.scrollTop};
  stage.setPointerCapture(event.pointerId);
  stage.classList.add('panning');
});
stage.addEventListener('pointermove',event => {
  if (!pan || event.pointerId !== pan.id) return;
  stage.scrollLeft = pan.left+pan.x-event.clientX;
  stage.scrollTop = pan.top+pan.y-event.clientY;
});
stage.addEventListener('lostpointercapture',event => {
  if (!pan || event.pointerId !== pan.id) return;
  pan = null;
  stage.classList.remove('panning');
});
stage.addEventListener('auxclick',e => { if (e.button === 1) e.preventDefault(); });

function bindNumber(id,change){
  const input = $(id);
  input.addEventListener('change',() => {
    const value = input.valueAsNumber;
    const fallback = Number(input.defaultValue);
    const min = input.min === '' ? -1e6 : Number(input.min);
    const max = input.max === '' ? 1e6 : Number(input.max);
    const result = clamp(Number.isFinite(value) ? value : fallback,min,max);
    input.value = result;
    change(result);
    updateInfo();
    requestPreview();
  });
}

function updateInfo(){
  const surface = artwork();
  const {width,height} = outputSize(surface,params.dpi);
  $('pxInfo').textContent = `${width} × ${height} px`;
  $('info').textContent = state.layers.length ? `${round1(surface.w)} × ${round1(surface.h)} mm` : '';
  $('btnExport').disabled = $('btnMockup').disabled = exporting || !state.layers.length;
}

function renderLayers(){
  const buttons = state.layers.slice().reverse().map(layer => {
    const button = document.createElement('button');
    button.className = 'layerItem';
    button.dataset.kind = layer.type;
    button.textContent = layer.type === 'image' ? layer.name : layer.text.split('\n')[0] || '(empty text)';
    button.title = button.textContent;
    button.setAttribute('aria-pressed',String(layer === state.selected));
    button.onclick = () => selectLayer(layer);
    return button;
  });
  $('layerList').replaceChildren(...buttons);
  const index = state.layers.indexOf(state.selected);
  $('layerUp').disabled = index < 0 || index === state.layers.length-1;
  $('layerDown').disabled = index < 1;
  $('deleteLayer').disabled = index < 0;
}

function syncGeometry(){
  const image = currentImage(), text = currentText();
  if (image){
    display('wmm',image.w);
    display('hmm',image.h);
    display('posX',image.x);
    display('posY',image.y);
    display('imgRot',image.rotation);
  }
  if (text){
    display('txX',text.x);
    display('txY',text.y);
    display('txRot',text.rotation);
  }
}

function syncInspector(){

  const image = currentImage(), text = currentText();
  $('imageEditor').hidden = !image;
  $('textEditor').hidden = !text;
  $('cropCircle').checked = !!image?.crop?.circle;
  $('btnCropReset').disabled = !image?.crop;
  if (image){
    for (const name of ['brightness','contrast','gamma','usRadius','usAmount']) $(name).value = $(name+'N').value = image[name];
    $('lockAspect').checked = image.lockAspect;
    $('invert').checked = image.invert;
    $('algo').value = image.algo;
    for (const [id,prop] of [['flipX','flipX'],['flipY','flipY']]) $(id).setAttribute('aria-pressed',String(image[prop]));
  }
  if (text){
    $('txText').value = text.text;
    $('txFont').value = text.font;
    $('txMode').value = text.mode;
    $('txBold').setAttribute('aria-pressed',String(text.bold));
    $('txItalic').setAttribute('aria-pressed',String(text.italic));
    display('txSize',text.size);
    display('txOffset',text.radius);
  }
  syncGeometry();
}

function selectLayer(layer){
  if (cropUI.layer && layer !== cropUI.layer) endCrop();
  state.selected = layer;
  if (layer?.type === 'text') $('textEditor').classList.remove('closed');
  renderLayers();
  syncInspector();
  drawOverlay();
  updateInfo();
}

function reorderLayer(direction){
  const index = state.layers.indexOf(state.selected);
  const other = index+direction;
  if (index < 0 || other < 0 || other >= state.layers.length) return;
  [state.layers[index],state.layers[other]] = [state.layers[other],state.layers[index]];
  renderLayers();
  requestPreview();
}
$('layerUp').onclick = () => reorderLayer(1);
$('layerDown').onclick = () => reorderLayer(-1);
$('deleteLayer').onclick = () => {
  const i = state.layers.indexOf(state.selected);
  if (i < 0) return;
  if (cropUI.layer) endCrop();
  state.layers.splice(i,1);
  selectLayer(state.layers[Math.min(i,state.layers.length-1)] || null);
  requestPreview();
};

function readImage(file){
  return new Promise((resolve,reject) => {
    const url = URL.createObjectURL(file), image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({image,name: file.name || 'Pasted image'});
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(file.name || 'Pasted image'));
    };
    image.src = url;
  });
}

async function addImages(inputs){
  const results = await Promise.allSettled(inputs);
  let last;
  const failed = [];
  for (const result of results){
    if (result.status === 'rejected'){
      failed.push(result.reason.message);
      continue;
    }
    const {image,name} = result.value;
    const aspect = (image.naturalHeight || image.height)/(image.naturalWidth || image.width);
    const w = clamp(Math.min(100,180/aspect),1,2000), h = clamp(w*aspect,1,2000);
    const surface = artwork();
    const n = state.layers.filter(layer => layer.type === 'image').length;
    const baseX = params.boardOn ? surface.w/2 : state.layers.length ? surface.x+surface.w/2 : w/2;
    const baseY = params.boardOn ? surface.h/2 : state.layers.length ? surface.y+surface.h/2 : h/2;
    const shift = n ? 5*((n-1)%4+1) : 0;
    last = {type: 'image',name,image,w,h,x: baseX+shift,y: baseY+shift,rotation: 0,
      flipX: false,flipY: false,lockAspect: true,crop: null,
      invert: MATERIALS[params.material].invert, ...defaultEdits};
    if (typeof result.value.preparedInvert === 'boolean'){ last.customInvert = true; last.invert = result.value.preparedInvert; }
    state.layers.push(last);
  }
  if (last){
    selectLayer(last);
    requestPreview();
  }
  if (failed.length) alert('Could not open: '+failed.join(', '));
}

$('btnOpen').onclick = () => $('fileInput').click();
$('fileInput').onchange = event => {
  addImages(Array.from(event.target.files,readImage));
  event.target.value = '';
};
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  stage.classList.add('dragover');
});
document.addEventListener('dragleave',event => {
  if (!event.relatedTarget) stage.classList.remove('dragover');
});
document.addEventListener('drop',event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  stage.classList.remove('dragover');
  const files = [...event.dataTransfer.files].filter(f => f.type.startsWith('image/') || !f.type);
  addImages(files.map(readImage));
});
document.addEventListener('paste',event => {
  if (event.target.closest?.('input,textarea,[contenteditable]')) return;
  const files = [...event.clipboardData.items].filter(i => i.kind === 'file' && i.type.startsWith('image/'))
    .map(i => i.getAsFile()).filter(Boolean);
  if (files.length) addImages(files.map(readImage));
});
/* test image: gradient sphere + bars + text — good for judging dithers */
$('btnSample').onclick = () => {
  const c = document.createElement('canvas');
  c.width = 900; c.height = 640;
  const x = c.getContext('2d');
  const lin = x.createLinearGradient(0,0,900,0);
  lin.addColorStop(0,'#000'); lin.addColorStop(1,'#fff');
  x.fillStyle = lin; x.fillRect(0,0,900,640);
  const rad = x.createRadialGradient(450,300,20,450,300,240);
  rad.addColorStop(0,'#fff'); rad.addColorStop(1,'#111');
  x.fillStyle = rad;
  x.beginPath(); x.arc(450,300,220,0,7); x.fill();
  for (let i=0;i<10;i++){
    x.fillStyle = `hsl(0,0%,${i*11}%)`;
    x.fillRect(40+i*82, 560, 78, 60);
  }
  x.fillStyle='#000'; x.font='bold 46px Segoe UI';
  x.fillText('Laser Dither Test', 40, 70);
  x.fillStyle='#fff';
  x.fillText('Laser Dither Test', 500, 530);
  addImages([Promise.resolve({image: c, name: 'Test image'})]);
};



function resizeCrop(){
  if (!cropUI.layer) return;
  const {w,h} = imageRegion({...cropUI.layer,crop: null});
  cropUI.scale = Math.max(0.001,Math.min((stage.clientWidth-40)/w,(stage.clientHeight-40)/h,1));
  const cv = $('cropCanvas');
  resizeCanvas(cv,Math.max(1,Math.round(w*cropUI.scale)),Math.max(1,Math.round(h*cropUI.scale)));
  drawCrop();
}

function beginCrop(){
  const layer = currentImage();
  if (!layer || cropUI.layer) return;
  nativeTask?.controller.abort();
  cropUI.layer = layer;
  const {w,h} = imageRegion(layer);
  cropUI.rect = layer.crop ? {...layer.crop} : {x: w/10,y: h/10,w: w*0.8,h: h*0.8};
  if ($('cropCircle').checked) constrainCircle();
  wrap.hidden = $('dropMsg').hidden = true;
  $('cropCanvas').hidden = $('cropActions').hidden = false;
  updateMinimap();
  resizeCrop();
}

function endCrop(){
  cropUI.layer = cropUI.rect = cropUI.drag = null;
  $('cropCanvas').hidden = $('cropActions').hidden = true;
  syncInspector();
  requestPreview();
}

function setCrop(layer,crop){
  layer.crop = crop;
  if (layer.lockAspect){
    const {w,h} = imageRegion(layer);
    layer.h = clamp(layer.w*h/w,1,2000);
  }
  updateInfo();
}

$('btnCrop').onclick = beginCrop;
$('btnCropCancel').onclick = endCrop;
$('btnCropApply').onclick = () => {
  if (!cropUI.layer) return;
  setCrop(cropUI.layer,{...cropUI.rect,circle: $('cropCircle').checked});
  endCrop();
};
$('btnCropReset').onclick = () => {
  if (!currentImage()) return;
  setCrop(currentImage(),null);
  endCrop();
};
$('cropCircle').onchange = () => {
  if (!cropUI.layer){ beginCrop(); return; }
  if ($('cropCircle').checked) constrainCircle();
  drawCrop();
};
function constrainCircle(){
  const cr = cropUI.rect; if (!cr) return;
  const s = Math.min(cr.w, cr.h);
  cr.x += (cr.w-s)/2; cr.y += (cr.h-s)/2;
  cr.w = cr.h = s;
}

function drawCrop(){
  const cv = $('cropCanvas'), x = cv.getContext('2d');
  const im = cropUI.layer.image, s = cropUI.scale, cr = cropUI.rect;
  x.clearRect(0,0,cv.width,cv.height);
  x.drawImage(im, 0, 0, cv.width, cv.height);
  // dim outside
  x.fillStyle='rgba(0,0,0,0.55)';
  x.beginPath();
  x.rect(0,0,cv.width,cv.height);
  if ($('cropCircle').checked)
    x.ellipse(s*(cr.x+cr.w/2), s*(cr.y+cr.h/2), s*cr.w/2, s*cr.h/2, 0, 0, Math.PI*2, true);
  else {
    // counter-clockwise inner rect to punch a hole
    x.moveTo(s*cr.x, s*cr.y);
    x.lineTo(s*cr.x, s*(cr.y+cr.h));
    x.lineTo(s*(cr.x+cr.w), s*(cr.y+cr.h));
    x.lineTo(s*(cr.x+cr.w), s*cr.y);
    x.closePath();
  }
  x.fill('evenodd');
  // border
  x.strokeStyle='#4da3ff'; x.lineWidth=1.5;
  if ($('cropCircle').checked){
    x.beginPath();
    x.ellipse(s*(cr.x+cr.w/2), s*(cr.y+cr.h/2), s*cr.w/2, s*cr.h/2, 0, 0, Math.PI*2);
    x.stroke();
  }
  x.strokeRect(s*cr.x, s*cr.y, s*cr.w, s*cr.h);
  // handles
  x.fillStyle='#4da3ff';
  for (const [hx,hy] of cropHandles()){
    x.fillRect(hx-5, hy-5, 10, 10);
  }
}
function cropHandles(){
  const s=cropUI.scale, cr=cropUI.rect;
  return [
    [s*cr.x, s*cr.y], [s*(cr.x+cr.w), s*cr.y],
    [s*cr.x, s*(cr.y+cr.h)], [s*(cr.x+cr.w), s*(cr.y+cr.h)],
  ];
}

$('cropCanvas').addEventListener('pointerdown', e => {
  const cv=$('cropCanvas'), r=cv.getBoundingClientRect();
  const px=(e.clientX-r.left)*cv.width/r.width, py=(e.clientY-r.top)*cv.height/r.height;
  if (e.button !== 0 || !cropUI.layer) return;
  const hs = cropHandles();
  const names=['nw','ne','sw','se'];
  cropUI.drag=null;
  for (let i=0;i<4;i++){
    if (Math.abs(px-hs[i][0])<12 && Math.abs(py-hs[i][1])<12){
      cropUI.drag={type:names[i], sx:px, sy:py, start:{...cropUI.rect}};
      break;
    }
  }
  const s=cropUI.scale, cr=cropUI.rect;
  if (!cropUI.drag &&
      px>s*cr.x && px<s*(cr.x+cr.w) && py>s*cr.y && py<s*(cr.y+cr.h))
    cropUI.drag={type:'move', sx:px, sy:py, start:{...cropUI.rect}};
  if (cropUI.drag) cv.setPointerCapture(e.pointerId);
});
$('cropCanvas').addEventListener('pointermove', e => {
  if (!cropUI.drag) return;
  const cv=$('cropCanvas'), r=cv.getBoundingClientRect();
  const px=(e.clientX-r.left)*cv.width/r.width, py=(e.clientY-r.top)*cv.height/r.height;
  const d=cropUI.drag, s=cropUI.scale;
  const dx=(px-d.sx)/s, dy=(py-d.sy)/s;
  const im=cropUI.layer.image;
  const iw=im.naturalWidth||im.width, ih=im.naturalHeight||im.height;
  const cr=cropUI.rect, st=d.start;
  const circle=$('cropCircle').checked;
  const MIN=Math.min(16, iw, ih);

  if (d.type==='move'){
    cr.x=Math.min(Math.max(0, st.x+dx), iw-st.w);
    cr.y=Math.min(Math.max(0, st.y+dy), ih-st.h);
  } else {
    let x0=st.x, y0=st.y, x1=st.x+st.w, y1=st.y+st.h;
    if (d.type.includes('w')) x0=Math.min(Math.max(0, st.x+dx), x1-MIN);
    if (d.type.includes('e')) x1=Math.max(Math.min(iw, st.x+st.w+dx), x0+MIN);
    if (d.type.includes('n')) y0=Math.min(Math.max(0, st.y+dy), y1-MIN);
    if (d.type.includes('s')) y1=Math.max(Math.min(ih, st.y+st.h+dy), y0+MIN);
    cr.x=x0; cr.y=y0; cr.w=x1-x0; cr.h=y1-y0;
    if (circle){
      const sz=Math.min(cr.w, cr.h);
      if (d.type.includes('w')) cr.x=x1-sz;
      if (d.type.includes('n')) cr.y=y1-sz;
      cr.w=cr.h=sz;
    }
  }
  drawCrop();
});
$('cropCanvas').addEventListener('pointerup', () => cropUI.drag=null);

$('cropCanvas').addEventListener('lostpointercapture', () => cropUI.drag=null);

const FONT_CANDIDATES = [
  'Arial','Arial Black','Bahnschrift','Book Antiqua','Brush Script MT',
  'Calibri','Cambria','Candara','Comic Sans MS','Consolas','Constantia',
  'Corbel','Courier New','Franklin Gothic Medium','Gabriola','Garamond',
  'Georgia','Impact','Ink Free','Lucida Console','Lucida Handwriting',
  'MV Boli','Palatino Linotype','Segoe Print','Segoe Script','Segoe UI',
  'Segoe UI Black','Sitka','Tahoma','Times New Roman','Trebuchet MS','Verdana',
  // common on mac/linux
  'Helvetica','Helvetica Neue','Futura','Optima','Baskerville','Didot',
  'American Typewriter','Chalkboard','Marker Felt','DejaVu Sans','Liberation Serif',
];


const FONT_KEY = 'ditherStudio.localFontFamilies';
function showFonts(families){
  const names = [...new Set([...FONT_CANDIDATES,...families])].sort((a,b) => a.localeCompare(b));
  $('fontNames').replaceChildren(...names.map(name => new Option(name,name)));
}
function cachedFonts(){
  try {
    const names = JSON.parse(localStorage.getItem(FONT_KEY) || '[]');
    return Array.isArray(names) ? names.filter(name => typeof name === 'string') : [];
  } catch { return []; }
}
const savedFonts = cachedFonts();
showFonts(savedFonts);
if (savedFonts.length){
  $('btnLocalFonts').textContent = 'Refresh installed fonts';
  $('fontStatus').textContent = `${savedFonts.length} installed families cached`;
}
if (typeof window.queryLocalFonts !== 'function'){
  $('btnLocalFonts').disabled = true;
  $('btnLocalFonts').title = 'Installed font listing is unavailable in this browser. Enter a font name to use it.';
}
$('btnLocalFonts').onclick = async () => {
  const button = $('btnLocalFonts'), status = $('fontStatus');
  button.disabled = true;
  status.textContent = 'Reading installed font names…';
  try {
    const fonts = await window.queryLocalFonts();
    const names = [...new Set(fonts.map(font => font.family).filter(Boolean))];
    if (!names.length){ status.textContent = 'No installed font names returned.'; return; }
    try { localStorage.setItem(FONT_KEY,JSON.stringify(names)); } catch {}
    showFonts(names);
    button.textContent = 'Refresh installed fonts';
    status.textContent = `${names.length} installed families loaded`;
  } catch {
    status.textContent = 'Could not list fonts. Enter an installed font name directly.';
  } finally { button.disabled = false; }
};

$('btnAddText').onclick = () => {
  const surface = artwork();
  const layer = {type: 'text',text: 'Your text',font: currentText()?.font || 'Arial',
    size: clamp(round1(surface.h/8),3,500),mode: 'burn',bold: false,italic: false,
    x: surface.x+surface.w/2,y: surface.y+surface.h/4,rotation: 0,radius: 30};
  state.layers.push(layer);
  selectLayer(layer);
  $('txText').focus();
  $('txText').select();
  requestPreview();
};

$('txText').oninput = event => {
  if (!currentText()) return;
  currentText().text = event.target.value;
  renderLayers();
  updateInfo();
  requestPreview();
};
$('txFont').onchange = event => {
  if (!currentText()) return;
  currentText().font = event.target.value.trim() || 'Arial';
  const layer = currentText();
  event.target.value = layer.font;
  updateInfo();
  requestPreview();
  document.fonts?.ready.then(requestPreview);
};
$('txFont').onkeydown = event => { if (event.key === 'Enter') event.target.blur(); };
$('txMode').onchange = event => {
  if (currentText()) currentText().mode = event.target.value;
  requestPreview();
};
for (const [id,prop] of [['txBold','bold'],['txItalic','italic']]){
  $(id).onclick = () => {
    const text = currentText();
    if (!text) return;
    text[prop] = !text[prop];
    $(id).setAttribute('aria-pressed',String(text[prop]));
    updateInfo();
    requestPreview();
  };
}
for (const [id,prop] of [['txX','x'],['txY','y'],['txSize','size'],['txRot','rotation'],['txOffset','radius']]){
  bindNumber(id,value => { if (currentText()) currentText()[prop] = value; });
}

function changeImageSize(axis,value){
  const image = currentImage();
  if (!image) return;
  const other = axis === 'w' ? 'h' : 'w';
  if (image.lockAspect) image[other] = clamp(image[other]*value/image[axis],1,2000);
  image[axis] = value;
  syncGeometry();
}
bindNumber('wmm',value => changeImageSize('w',value));
bindNumber('hmm',value => changeImageSize('h',value));
for (const [id,prop] of [['posX','x'],['posY','y'],['imgRot','rotation']]){
  bindNumber(id,value => { if (currentImage()) currentImage()[prop] = value; });
}
$('lockAspect').onchange = e => { if (currentImage()) currentImage().lockAspect = e.target.checked; };
for (const prop of ['flipX','flipY']){
  $(prop).onclick = () => {
    const image = currentImage();
    if (!image) return;
    image[prop] = !image[prop];
    $(prop).setAttribute('aria-pressed',String(image[prop]));
    requestPreview();
  };
}
$('btnCenter').onclick = () => {
  const image = currentImage(), surface = artwork();
  if (!image) return;
  image.x = surface.x+surface.w/2;
  image.y = surface.y+surface.h/2;
  syncGeometry();
  requestPreview();
};

for (const prop of ['brightness','contrast','gamma','usRadius','usAmount']){
  const slider = $(prop);
  const set = value => {
    if (currentImage()) currentImage()[prop] = value;
    slider.value = $(prop+'N').value = value;
    requestPreview();
  };
  slider.oninput = () => set(slider.valueAsNumber);
  bindNumber(prop+'N',set);
}
$('btnResetAdj').onclick = () => {
  const image = currentImage();
  if (!image) return;
  for (const name of ['brightness','contrast','gamma','usRadius','usAmount']) image[name] = defaultEdits[name];
  syncInspector();
  requestPreview();
};
$('algo').onchange = e => {
  if (currentImage()) currentImage().algo = e.target.value;
  requestPreview();
};
$('invert').onchange = e => {
  const image = currentImage();
  if (image){
    image.invert = e.target.checked;
    image.customInvert = true;
  }
  requestPreview();
};
$('material').onchange = e => {
  params.material = e.target.value;
  for (const layer of state.layers){
    if (layer.type === 'image' && !layer.customInvert) layer.invert = MATERIALS[params.material].invert;
  }
  syncInspector();
  requestPreview();
};

function syncBoard(){
  $('boardCtl').hidden = !params.boardOn;
  $('boardWLabel').textContent = params.boardRound ? 'Diameter (mm)' : 'Width (mm)';
  $('boardHRow').hidden = params.boardRound;
  $('btnBoardPreview').textContent = params.boardPreview ? 'Back to editing' : 'Preview placement';
  $('btnBoardPreview').setAttribute('aria-pressed',String(params.boardPreview));
  $('btnCenter').hidden = !params.boardOn;
}

$('boardOn').onchange = e => {
  params.boardOn = e.target.checked;
  if (params.boardOn && !state.hasShownBoard && state.layers.length){
    const composition = surfaceBounds(state.layers,params,false);
    const workpiece = artwork();
    const dx = (workpiece.w-composition.w)/2-composition.x;
    const dy = (workpiece.h-composition.h)/2-composition.y;
    for (const layer of state.layers){ layer.x += dx; layer.y += dy; }
    for (const guide of state.guides) guide.value += guide.axis === 'x' ? dx : dy;
    state.grid.x += dx;
    state.grid.y += dy;
  }
  if (params.boardOn) state.hasShownBoard = true;
  syncGeometry();
  syncBoard();
  updateInfo();
  requestPreview();
};
$('boardRound').onchange = e => {
  params.boardRound = e.target.checked;
  syncBoard();
  updateInfo();
  requestPreview();
};
$('btnBoardPreview').onclick = () => {
  if (cropUI.layer) endCrop();
  params.boardPreview = !params.boardPreview;
  syncBoard();
  requestPreview();
};

for (const id of ['boardW','boardH','dpi']) bindNumber(id,value => { params[id] = Math.round(value); });
$('previewMat').onchange = e => {
  params.previewMat = e.target.checked;
  if (!params.previewMat) params.engrave = false;
  $('btnEngrave').setAttribute('aria-pressed',String(params.engrave));
  requestPreview();
};
$('materialLandscape').onchange = e => { params.materialLandscape = e.target.checked; requestPreview(); };
$('btnEngrave').onclick = () => {
  params.engrave = !params.engrave;
  $('btnEngrave').setAttribute('aria-pressed',String(params.engrave));
  if (params.engrave) params.previewMat = $('previewMat').checked = true;
  requestPreview();
};
$('previewDots').onclick = () => {
  showDots = !showDots;
  $('previewDots').setAttribute('aria-pressed',String(showDots));
  requestPreview();
};
$('cancelPreview').onclick = () => {
  if (!nativeTask) return;
  nativeFailure = {key:nativeTask.key,message:'Preview cancelled. Change DPI or retry'};
  nativeTask.controller.abort();
  $('retryPreview').hidden = false;
};
$('retryPreview').onclick = () => {
  nativeFailure = null;
  $('retryPreview').hidden = true;
  requestPreview();
};
$('zoom').onchange = e => setZoom(e.target.value === 'fit' ? 'fit' : Number(e.target.value));
window.addEventListener('resize',() => { resizeCrop(); requestPreview(); });

$('gridOn').onchange = e => {
  if (e.target.checked && !state.grid.positioned){
    const surface = artwork();
    state.grid.x = surface.x+state.grid.step/2;
    state.grid.y = surface.y+state.grid.step/2;
    state.grid.positioned = true;
  }
  state.grid.on = e.target.checked;
  requestPreview();
};
$('gridSnap').onchange = e => { state.grid.snap = e.target.checked; };
bindNumber('gridStep',value => { state.grid.step = value; });
for (const [id,axis] of [['guideV','x'],['guideH','y']]){
  $(id).onclick = () => {
    const surface = artwork();
    const length = axis === 'x' ? surface.w : surface.h;
    state.guides.push({axis,value: surface[axis]+length/2});
    requestPreview();
  };
}
$('clearGuides').onclick = () => {
  state.guides = [];
  requestPreview();
};

let exporting = false;
let exportController;
$('cancelExport').onclick = () => exportController?.abort();
async function download(mockup){
  if (exporting || !state.layers.length) return;
  const job = {...params,exportAlpha: $('exportAlpha').checked};
  const layers = state.layers.map(layer => ({...layer}));
  const input = $('mockupDpi');
  const dpi = mockup ? Math.round(clamp(input.valueAsNumber || 300,10,1200)) : job.dpi;
  if (mockup) input.value = dpi;
  const key = currentNativeKey();
  const ready = nativePreview?.key === key ? nativePreview.bitmap : null;
  nativeTask?.controller.abort();
  const controller = new AbortController();
  exportController = controller;
  $('cancelExport').hidden = false;
  exporting = true;
  const status = $('exportStatus');
  status.textContent = `Rendering ${mockup ? 'mockup' : 'engraving'} at ${dpi} DPI…`;
  updateInfo();
  try {
    await nextTask();
    if (mockup) await MATERIAL_PHOTOS[job.material]?.ready;
    const {blob,filename} = await renderDownload(layers,job,dpi,mockup,{
      bitmap: ready, signal: controller.signal,
      progress: value => { status.textContent = `Rendering ${dpi} DPI · ${Math.round(value*100)}%`; }
    });
    abortNative(controller.signal);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href),10000);
    status.textContent = filename;
  } catch (error){
    status.textContent = error.name === 'AbortError' ? 'Export cancelled.' : error.message;
  } finally {
    exporting = false;
    $('cancelExport').hidden = true;
    updateInfo();
    requestPreview();
  }
}
$('btnExport').onclick = () => download(false);
$('btnMockup').onclick = () => download(true);

syncBoard();
selectLayer(null);
for (const material of Object.values(MATERIAL_PHOTOS)) material.ready.then(requestPreview);
/* ---------------- collapsible sidebar sections ---------------- */
const SEC_KEY = 'ditherStudio.closedSections';
(function initSections(){
  const title = sec => sec.querySelector('h2').textContent;
  let closed = null;
  try { closed = JSON.parse(localStorage.getItem(SEC_KEY) || 'null'); } catch(e){}
  if (!Array.isArray(closed))
    closed = ['Board / workpiece', 'Crop', 'Adjustments', 'Enhance (unsharp mask)'];
  document.querySelectorAll('#sidebar .sec').forEach(sec => {
    if (closed.includes(title(sec))) sec.classList.add('closed');
    sec.querySelector('h2').addEventListener('click', () => {
      sec.classList.toggle('closed');
      const now = [...document.querySelectorAll('#sidebar .sec.closed')].map(title);
      try { localStorage.setItem(SEC_KEY, JSON.stringify(now)); } catch(e){}
    });
  });
})();


