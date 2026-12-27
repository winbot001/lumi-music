const { spawn }=require('child_process');
const path=require('path');
const fs=require('fs');
const size=384, pixels=size*size, bytes=pixels*4;
const source=process.argv[2];
const output=process.argv[3];
if(!source||!output||!fs.statSync(source).isDirectory()||!fs.statSync(output).isDirectory())throw Error('usage: node tools/prepare-pet-actions.cjs <local source dir> <existing output dir> [--kungfu-alt]');
const clips=[['dance','Lumi-Dance-Silent.mp4','white'],['dance-alt','Lumi-Dance2.mp4','black'],['kungfu','Lumi-KungFu-Silent.mp4','white'],['kungfu-alt','lumi_kongfu.mp4','white']];
function matte(buf,kind,glow){
  const seen=new Uint8Array(pixels), queue=new Int32Array(pixels);
  let head=0,tail=0;
  function add(i){
    if(seen[i])return;
    seen[i]=1;
    const j=i*4, r=buf[j],g=buf[j+1],b=buf[j+2];
    const hi=Math.max(r,g,b),lo=Math.min(r,g,b);
    // lumi_kongfu opens and closes on black with a circular wipe into white.
    // The neutral grey antialias pixels on that moving seam must not form a
    // closed barrier around the white part. Only flood from the exterior so
    // the visor and white shell highlights inside the blue outlines survive.
    // The antenna and hover base have cyan bloom already mixed with the
    // source black or white. Estimate its coverage from the chroma and
    // reconstruct it after cleaning the solid foreground.
    const bloom=glow && b-r>=12 && g-r>=10 &&
      ((kind==='wipe' && hi<=125 && b>r*1.8) || (b>=241 && g>=233));
    if(bloom)glow[i]=Math.min(255,Math.round(255*(hi-lo)/205));
    if(bloom || (kind==='wipe' ? hi<=21 || hi-lo<=9 || (lo>=239 && hi-lo<=14)
                     : kind==='white' ? lo>=239 && hi-lo<=14 : hi<=21)){
      queue[tail++]=i; buf[j+3]=0;
    }
  }
  for(let x=0;x<size;x++){add(x);add(pixels-size+x);}
  for(let y=1;y<size-1;y++){add(y*size);add(y*size+size-1);}
  while(head<tail){
    const i=queue[head++], x=i%size;
    if(x>0)add(i-1);if(x<size-1)add(i+1);
    if(i>=size)add(i-size);if(i<pixels-size)add(i+size);
  }
}
function polish(buf,kind){
  // Keep all connected character pieces, including the detached levitation base.
  // Remove tiny specks, detached floor shadows, and thin wipe remnants.
  const visited=new Uint8Array(pixels), q=new Int32Array(pixels);
  for(let i=0;i<pixels;i++){
    if(!buf[i*4+3]||visited[i])continue;
    let start=0,end=0,minY=size,maxY=0,minX=size,maxX=0;
    function add(j){if(visited[j]||!buf[j*4+3])return;visited[j]=1;q[end++]=j;}
    add(i);
    while(start<end){const j=q[start++],x=j%size,y=(j/size)|0;
      minY=Math.min(minY,y);maxY=Math.max(maxY,y);minX=Math.min(minX,x);maxX=Math.max(maxX,x);
      if(x>0)add(j-1);if(x<size-1)add(j+1);if(y>0)add(j-size);if(y<size-1)add(j+size);
    }
    const seam=kind==='wipe' && maxY<size*.05 && maxY-minY<=2;
    if(seam||end<=8||(minY>size*.73&&maxY-minY<=8&&maxX-minX>2*(maxY-minY+1))){
      for(let j=0;j<end;j++)buf[q[j]*4+3]=0;
    }
  }
  // Subpixel antialias only the 1px matte boundary, not the interior whites.
  const alpha=new Uint8Array(pixels);
  for(let i=0;i<pixels;i++)alpha[i]=buf[i*4+3];
  for(let y=1;y<size-1;y++)for(let x=1;x<size-1;x++){
    const i=y*size+x;
    if(!alpha[i])continue;
    const empty=(alpha[i-1]===0)+(alpha[i+1]===0)+(alpha[i-size]===0)+(alpha[i+size]===0);
    if(!empty)continue;
    const j=i*4,lo=Math.min(buf[j],buf[j+1],buf[j+2]),hi=Math.max(buf[j],buf[j+1],buf[j+2]);
    const distance=kind==='wipe'?Math.min(255-lo,hi):kind==='white'?255-lo:hi;
    if(distance<75&&hi-lo<35)buf[j+3]=Math.round(255*Math.max(.15,Math.min(1,distance/75)));
  }
}
async function convert([id,name,kind]){
  const vf='fps=24,scale=384:384:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=384:384:(ow-iw)/2:(oh-ih)/2:color='+kind+',format=rgba';
  const dec=spawn('ffmpeg',['-hide_banner','-loglevel','error','-i',path.join(source,name),'-an','-vf',vf,'-f','rawvideo','-pix_fmt','rgba','pipe:1'],{stdio:['ignore','pipe','inherit']});
  const enc=spawn('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','rawvideo','-pix_fmt','rgba','-s','384x384','-r','24','-i','pipe:0','-an','-c:v','libvpx-vp9','-pix_fmt','yuva420p','-b:v','0','-crf',id==='kungfu-alt'?'20':'27','-deadline','good','-cpu-used','4',path.join(output,id+'.webm')],{stdio:['pipe','ignore','inherit']});
  const done=p=>new Promise((res,rej)=>{p.once('error',rej);p.once('close',code=>code===0?res():rej(Error('exit '+code)));});
  const d=done(dec),e=done(enc); let pending=Buffer.alloc(0),count=0;
  for await(const chunk of dec.stdout){
    pending=Buffer.concat([pending,chunk]);
    while(pending.length>=bytes){
      const frame=Buffer.from(pending.subarray(0,bytes));pending=pending.subarray(bytes);
      // The white padding remains fixed, so sample inside the actual picture.
      const key=id==='kungfu-alt' && frame[4*(size*2+16)+1]<32 ? 'wipe' : kind;
      const glow=id==='kungfu-alt'?new Uint8Array(pixels):null;
      matte(frame,key,glow);polish(frame,key);
      if(glow)for(let i=0;i<pixels;i++){
        if(!glow[i])continue;
        frame[i*4]=45;frame[i*4+1]=243;frame[i*4+2]=252;frame[i*4+3]=glow[i];
      }
      if(!enc.stdin.write(frame))await new Promise(r=>enc.stdin.once('drain',r));
      count++;
    }
  }
  enc.stdin.end();await Promise.all([d,e]);if(pending.length||count<190)throw Error('incomplete frames '+count);
  console.log(id,count);
}
async function stage(id,name){
  await new Promise((resolve,reject)=>{
    const p=spawn('ffmpeg',['-hide_banner','-loglevel','error','-y','-i',path.join(source,name),'-an','-vf','fps=24,scale=480:480:force_original_aspect_ratio=decrease:force_divisible_by=2','-c:v','libvpx-vp9','-b:v','0','-crf','30','-deadline','good','-cpu-used','4','-pix_fmt','yuv420p',path.join(output,id+'.webm')],{stdio:'inherit'});
    p.once('error',reject);p.once('close',c=>c===0?resolve():reject(Error('exit '+c)));
  });
}
(async()=>{
  if(process.argv[4]==='--kungfu-alt')return convert(clips.find(([id])=>id==='kungfu-alt'));
  if(process.argv[4])throw Error('Unknown option '+process.argv[4]);
  for(const clip of clips)await convert(clip);
  await stage('sword-dance','Lumi-Sword-Dance-Silent.mp4');
  await stage('sword-flight','Lumi-Sword-Flight-Silent.mp4');
})().catch(e=>{console.error(e);process.exitCode=1});
