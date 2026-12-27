'use strict';
// Reuse the unchanged 45.8.2 executable, packaged scripts and runtime from the
// approved local hotfix. Copy only application resources from the Motion tree.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const root = path.join(__dirname, '..');
const source = process.env.LUMI_MOTION_RUNTIME;
if (!source) throw Error('Set LUMI_MOTION_RUNTIME to an extracted, verified Lumi Music 2.1 Motion x64 runtime');
const probe = process.argv.includes('--probe');
const out = probe ? path.resolve(root,'../.agent-progress/lumi21-motion-check') : path.join(root,'dist/Lumi Music Motion');
const app = path.join(out,'resources/app');
const digest = b => crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
const hash = f => digest(fs.readFileSync(f));
const folders = new Set();
function copy(src, dst) {
  const dir = path.dirname(dst);
  if (!folders.has(dir)) { fs.mkdirSync(dir, {recursive:true}); folders.add(dir); }
  if (fs.existsSync(dst) && hash(src) === hash(dst)) return;
  fs.copyFileSync(src,dst);
}
const manifest = ['electron.exe 6C5E608D5AD6AABC47D95D1FF1769187F511C8D25A3C825EA8C06F47A2063391'];
const runtime = [];
for (const group of ['','locales']) for (const entry of fs.readdirSync(path.join(source,group),{withFileTypes:true})) {
  if (!entry.isFile() || entry.name === 'Lumi Music.exe' || /[\u4e00-\u9fff]/.test(entry.name)) continue;
  const rel = path.join(group,entry.name);
  manifest.push(rel+' '+hash(path.join(source,rel)));
  runtime.push(rel);
}
if (hash(path.join(source,'Lumi Music.exe')) !== '4A011C68AE2FE2BF8972B14F30A60079D0FF52BF6BF016FF11F032BAE8E2C916') throw Error('Unexpected Electron binary');
const actual = digest(manifest.sort().join('\n'));
if (actual !== '52F1D04BB570BF24D446854A541874012A514055B38F70EBCAE739BECA4440D2') throw Error('Unexpected runtime manifest '+actual);
for (const rel of [...runtime,'Lumi Music.exe']) copy(path.join(source,rel),path.join(out,rel));
const files = ['main.js','preload.js','package.json'];
for (const dir of ['renderer','lib','assets','assets/covers','assets/pet-actions']) {
  for (const item of fs.readdirSync(path.join(root,dir),{withFileTypes:true})) {
    if (item.isFile() && /^[\w-]+\.(?:css|js|html|svg|png|ico|webm)$/.test(item.name)) files.push(dir+'/'+item.name);
  }
}
for (const rel of files) copy(path.join(root,rel),path.join(app,rel));
for (const name of ['app-window-verify','fullscreen-watch','ocr-local','text-replace','voice-local','window-inspect']) {
  const rel = 'tools/'+name+'.ps1';
  const helper = path.join(source,'resources/app',rel);
  const clean = f => fs.readFileSync(f,'utf8').split('# SIG # Begin signature block')[0].replace(/\r/g,'').trim();
  if (clean(helper) !== clean(path.join(root,rel))) throw Error('Changed system helper '+name);
  copy(helper,path.join(app,rel));
}
const pkg = require('../package.json');
pkg.devDependencies.electron='45.8.2';
fs.writeFileSync(path.join(app,'package.json'),JSON.stringify(pkg,null,2)+'\n');
if (probe) {
  // These two test files never enter the deliverable.
  copy(path.join(root,'tools/motion-probe.cjs'),path.join(app,'motion-probe.cjs'));
  const src = fs.readFileSync(path.join(root,'main.js'),'utf8');
  const hook = 'async function runSnapshot() {';
  if (!src.includes(hook)) throw Error('snapshot entry missing');
  fs.writeFileSync(path.join(app,'main.js'),src.replace(hook, hook+'\n  return require("./motion-probe.cjs")({app,mainWindow,petWindow,createLyricsWindow,getLyrics:()=>lyricsWindow,userDir,BrowserWindow});\n'));
}
console.log(JSON.stringify({out,files:files.length,probe,runtime:'45.8.2'}));
