"use strict";
(() => {

  const presets = {
    'Black Cup': 'Prepare light artwork for a black cup. Show the intended appearance on black. Do not invert the PNG. The dithering canvas will invert it once for engraving.',
    'White Cup': 'Prepare dark artwork that reads clearly against a white cup. Return normal artwork polarity.',
    Slate: 'Prepare light marks for dark slate. Deliver artwork in viewing polarity. The slate profile inverts for engraving.',
    Wood: 'Prepare dark marks and uncluttered midtones for wood grain. Deliver normal artwork polarity for the MDF, birch or rimu profile.'
  };
  const ground = ['Preserve the original background content.', 'Remove the background. Leave the empty area transparent.', 'Retain a small patch of ground touching the subject. Make the remaining background transparent.'];
  const dialog = $('workPanel');
  let original, result, material, revision = 0;
  const dark = () => ['Black Cup','Slate'].includes(material);
  function instructions(){
    $('workPrompt').value = [presets[material],ground[$('workGround').value],
      'Preserve exact source pixel dimensions, framing, proportions, positions, lettering and stroke widths. Return a PNG without added text, dithering, mockup or machine settings.'].join('\n');
    for (const b of $('workPresets').children) b.setAttribute('aria-pressed',String(b.dataset.material === material));
  }
  function refresh(){
    $('workSteps').hidden = !original;
    $('workComparison').hidden = !result;
    $('workApply').disabled = !result || !$('workPol').value;
    $('workOriginal').src = original?.image.src || '';
    $('workResult').src = result?.image.src || '';
    const invertView = dark() && $('workPol').value === 'engraving';
    $('workResult').style.filter = invertView ? 'invert(1)' : '';
    $('workResult').style.background = dark() && !invertView ? '#111' : '#eee';
    $('workResult').hidden = !$('workPol').value;
    $('workFilename').textContent = original?.name || '';
  }
  function clearResult(){
    result = null;
    $('workPol').value = '';
    $('workImport').value = '';
    $('workStatus').textContent = '';
  }
  function reset(){
    revision++; original = null; clearResult();
    material = 'Black Cup'; $('workGround').value = '0'; $('workSource').value = '';
    instructions(); refresh();
  }
  for (const name of Object.keys(presets)){
    const b = document.createElement('button'); b.textContent = 'Prepare for '+name;
    b.dataset.material = name;
    b.onclick = () => { revision++; material = name; clearResult(); instructions(); refresh(); };
    $('workPresets').append(b);
  }
  $('workGround').onchange = () => {revision++; clearResult(); instructions(); refresh();};
  $('workPol').onchange = refresh;
  $('prepareOpen').onclick = () => {reset(); dialog.showModal(); $('workSource').focus();};
  $('workCancel').onclick = () => dialog.close();
  dialog.addEventListener('close',()=>{if (!dialog.open) reset();});
  async function receive(file, source){
    if (!file || !dialog.open || (!source && !original)) return;
    const token = ++revision;
    if (source) original = null;
    clearResult(); refresh();
    try {
      if (!source && file.type !== 'image/png') throw Error('Choose a PNG for the edited result.');
      const decoded = await readImage(file);
      if (token !== revision || !dialog.open) return;
      if (source) original = decoded;
      else {
        if (decoded.image.naturalWidth !== original.image.naturalWidth || decoded.image.naturalHeight !== original.image.naturalHeight)
          throw Error('Return a PNG with the same pixel dimensions as the source.');
        result = decoded;
      }
    } catch(error){ if(token===revision) $('workStatus').textContent = 'Could not use this image. '+error.message; }
    refresh();
  }
  $('workSource').onchange = e => receive(e.target.files[0],true);
  $('workImport').onchange = e => receive(e.target.files[0],false);
  dialog.onpaste = e => {
    const file = Array.from(e.clipboardData.files)[0];
    e.stopPropagation();
    if(file){ e.preventDefault(); receive(file,!original || e.target.closest('#sourceArea')); }
  };
  for(const name of ['dragover','drop']) dialog.addEventListener(name,e=>{e.preventDefault();e.stopPropagation();});
  $('workCopy').onclick = async () => {
    try{await navigator.clipboard.writeText($('workPrompt').value);$('workStatus').textContent='Instructions copied.';}
    catch{$('workPrompt').select();$('workStatus').textContent='Copy the selected instructions.';}
  };
  $('workSave').onclick = () => {
    if(!original)return;
    const im=original.image, c=canvas(im.naturalWidth,im.naturalHeight);
    c.getContext('2d').drawImage(im,0,0);
    c.toBlob(blob=>{if(!blob)return;const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='work-source.png';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);});
  };
  $('workApply').onclick = () => {
    if(!result || !$('workPol').value || !dialog.open)return;
    const prepared = {image:result.image,name:original.name+' (prepared)',preparedInvert:dark() && $('workPol').value==='appearance'};
    dialog.close(); addImages([Promise.resolve(prepared)]);
  };
})();
