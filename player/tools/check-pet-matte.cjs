'use strict';
// node tools/check-pet-matte.cjs [path/to/kungfu-alt.webm]
// Decode the actual VP9 alpha plane. alpha_mode=1 alone also passes on an
// opaque rectangle, and the default native VP9 decoder can omit the plane.
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const assert=require('node:assert/strict');
const input=path.resolve(process.argv[2] || path.join(__dirname,'../assets/pet-actions/kungfu-alt.webm'));
const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',input]));
assert.equal(info.streams.length,1,'expected exactly one silent video stream');
const [v]=info.streams;
assert.deepEqual([v.codec_name,v.width,v.height,v.avg_frame_rate,v.tags.alpha_mode],['vp9',384,384,'24/1','1']);
assert.ok(Math.abs(Number(info.format.duration)-193/24)<.001,'duration changed');
const n=384*384;
const alpha=execFileSync('ffmpeg',['-v','error','-c:v','libvpx-vp9','-i',input,'-vf','alphaextract','-pix_fmt','gray','-f','rawvideo','pipe:1'],{maxBuffer:n*200});
assert.equal(alpha.length,n*193,'incorrect decoded frame count');
let min=100,max=0,maxOuter=0;
for(let frame=0;frame<193;frame++){
  const a=alpha.subarray(frame*n,(frame+1)*n);
  const ends=frame<20 || frame>=172;
  let count=0,outer=0,visor=0,base=0;
  for(let i=0;i<n;i++){
    const x=i%384,y=i/384|0;
    if(ends && (x<65||x>318||y<5||y>=365)) outer=Math.max(outer,a[i]);
    if(a[i]<80)continue;
    count++;
    if(x>=121&&x<264&&y>=91&&y<160)visor++;
    if(x>=172&&x<212&&y>=307&&y<335)base++;
    if((x<25||x>=359)&&(y<25||y>=359))assert.fail('opaque corner at frame '+frame);
  }
  const pct=100*count/n;
  min=Math.min(min,pct);max=Math.max(max,pct);maxOuter=Math.max(maxOuter,outer);
  assert.ok(pct>21 && pct<36,'foreground coverage '+pct.toFixed(2)+'% at frame '+frame);
  if(ends){
    assert.ok(outer<45,'exterior residue at frame '+frame);
    assert.ok(visor>=9800 && base>=600,'missing visor or floating base at frame '+frame);
  }
}
console.log('PASS 193 frames, 24 fps, 384x384 VP9 alpha, 8.042s, no audio');
console.log('Foreground '+min.toFixed(2)+'–'+max.toFixed(2)+'%, maximum outside alpha in 41 opening/closing frames '+maxOuter+'/255');
