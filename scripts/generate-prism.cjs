'use strict';
// The same geometry generates the shell, taskbar and gallery icons at build time.
const path = require('node:path');
const fs = require('node:fs/promises');
const root = path.join(__dirname, '..');
const ia32 = process.env.PRISM_TARGET_ARCH === 'ia32';
const gallery = path.join(root, '.build', ia32 ? 'embedded-gallery-ia32' : 'embedded-gallery');
const sharp = require(path.join(ia32 ? path.join(root, 'prism-gallery') : gallery, 'node_modules', 'sharp'));

// Prism V3: project a constant-width strip onto parallel fold lines.
function foldedRibbon() {
  const left = 98, right = 312, width = 181 * 410 / 1254;
  const slope = 0.515, gap = 47, run = slope * (right - left);
  const rise = width * Math.hypot(1, slope), corner = rise / (2 * slope);
  const top = (410 - 2 * run - gap) / 2;
  const mid = top + 2 * run - rise, bottom = mid + rise + gap;
  const x = left + width, inset = width * slope, tip = right - corner;
  const turn = right - gap / (2 * slope) - 4;
  const strip = (color, ...points) => '<path fill="'+color+'" d="M'+
    points.map(pair=>pair.map(n=>n.toFixed(4)).join(' ')).join('L')+'Z"/>';
  const shade = (id, vector, stops) => '<linearGradient id="'+id+'" '+vector+'>'+
    stops.map(([offset,color])=>'<stop offset="'+offset+'" stop-color="'+color+'"/>').join('')+
    '</linearGradient>';
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1640" height="1640" viewBox="0 0 410 410"><defs>',
    shade('side','x1="0" y1="0" x2=".15" y2=".65"',[[0,'#e4eaf2'],[.65,'#fff']]),
    shade('fold','x2="1" y2=".5"',[[0,'#e2efff'],[1,'#bdd6fc']]),
    shade('back','x2=".6" y2="1"',[[0,'#a9c9f7'],[1,'#e2efff']]),
    shade('lower','x1="0" y1="1" x2=".15" y2=".35"',[[0,'#dbe6f4'],[.7,'#fff']]),
    '</defs><rect width="410" height="410" rx="66" fill="#0096FA"/>',
    strip('url(#side)',[left,top],[x,top+inset-1],[x,mid-6-inset],[left,mid-6]),
    strip('url(#fold)',[left,mid-6],[x,mid-6-inset-38],[x,mid-6-inset]),
    strip('url(#back)',[turn-corner,203+rise/2],[turn,203],[right,bottom-run],[tip+1,bottom-run+rise/2+slope]),
    strip('white',[left,top],[left+corner,top-rise/2],[right,top+run-rise],[right,top+run],
      [x,mid+rise-inset+1],[left,mid+rise+1],[left,mid],[tip,top+run-rise/2]),
    strip('url(#lower)',[left,mid+rise],[x,mid+rise-inset],[x,bottom-inset+1],[left,bottom]),
    strip('white',[left,bottom],[tip,bottom-run+rise/2],[right,bottom-run],[right,bottom-run+rise],[left+corner,bottom+rise/2]),
    '</svg>'
  ].join('');
}

const artwork = Buffer.from(foldedRibbon());
function mark(size) {
  return sharp(artwork).resize(size,size).png().toBuffer();
}

async function generate() {
  const sizes = [16,20,24,32,40,48,64,128,256];
  const frames = await Promise.all(sizes.map(mark));
  const header = Buffer.alloc(6+16*frames.length);
  header.writeUInt16LE(1,2);
  header.writeUInt16LE(frames.length,4);
  let offset = header.length;
  frames.forEach((frame,i)=>{
    const pos = 6+i*16;
    header[pos] = header[pos+1] = sizes[i]%256;
    header.writeUInt16LE(1,pos+4);
    header.writeUInt16LE(32,pos+6);
    header.writeUInt32LE(frame.length,pos+8);
    header.writeUInt32LE(offset,pos+12);
    offset += frame.length;
  });
  const assets = path.join(root,'assets');
  const image = await mark(512);
  await fs.writeFile(path.join(assets,'pixiv.png'), image);
  await fs.writeFile(path.join(assets,'pixiv.ico'), Buffer.concat([header,...frames]));
  await fs.writeFile(path.join(gallery,'icon.png'), image);
}
module.exports=generate;
if(require.main===module)generate().catch(err=>{console.error(err);process.exitCode=1});
