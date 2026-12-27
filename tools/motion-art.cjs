'use strict';
// Produce Friction 1.0 expression presets, standalone editable SVGs and CSS
// from the same curves. The app does not evaluate imported scripts.
const fs = require('node:fs'), path = require('node:path');
const agent = require('../renderer/motion-agent');
const root = path.join(__dirname, '..');
function save(target, data) {
  const file = path.join(root, target);
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(file, data.trim() + '\n');
}
const base = 'art/assistant/';
const editable = svg => svg.replaceAll('currentColor','#3cbdc0')
  .replaceAll('class="ma-thought"','fill="#3cbdc0" stroke="none"')
  .replace(/class="([^"]+)"/g, (_, name) => 'data-layer="' + name + '"')
  .replace('aria-hidden="true"', '');
for (const name of agent.names) save(base + name + '.svg',editable(agent.icon(name)).replace('<svg ', '<svg width="240" height="240" '));
save('art/brand/lumi-awake.svg',editable(agent.emblem).replace('<svg ','<svg width="528" height="528" '));
const curves = [
  ['orbit','Radar rotation',1.8,'rotate','deg',function (t) { return 360*t; }],
  ['bob','Thinking dot Y',.9,'translateY','px',function (t) { return -3.8*Math.pow(Math.sin(Math.PI*t),4); }],
  ['read','OCR scan Y',1.6,'translateY','px',function (t) { return -6*Math.cos(2*Math.PI*t); }]
];
const frames = ['/* Generated with node tools/motion-art.cjs from the Friction curve definitions. */'];
for (const [id,title,period,method,unit,curve] of curves) {
  const rhs = curve.toString().split('return ')[1].split(';')[0];
  const script = 'var t = (frame / fps / '+period+') % 1; return base + '+rhs+';';
  save('art/friction/lumi-'+id+'.fexpr', [
    '[General]','author=Lumi Music','bindings="fps = $scene.fps;\\nframe = $frame;\\nbase = $value;"',
    'categories=Lumi','definitions=','description="Apply to '+title+' at 24 x 24. Period '+period+' s."',
    'highlighters=','id=music.lumi.'+id,'license=MIT','script="'+script+'"',
    'title=Lumi '+title,'url=','version=1'
  ].join('\n'));
  frames.push('@keyframes ma-'+id+' {');
  const count = id === 'orbit' ? 1 : 24;
  for (let i=0;i<=count;i++) {
    const round = n => Math.round(n*1000)/1000;
    frames.push('  '+round(i/count*100)+'% { transform:'+method+'('+round(curve(i/count))+unit+'); }');
  }
  frames.push('}');
}
save('renderer/motion-curves.css', frames.join('\n'));
