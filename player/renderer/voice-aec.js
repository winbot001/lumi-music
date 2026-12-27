// SPDX-License-Identifier: MIT
// Chromium cancels system playback at capture. This second pass uses only
// the player's own rendered samples; it does not request loopback access.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.LumiAEC=api;
})(globalThis,()=>{
  class EchoCanceller {
    constructor(){
      this.tail=new Float32Array(8192);
      this.filter=new Float32Array(64);
      this.delay=-1;this.age=0;
    }
    process(mic,render){
      if(mic.length!==render.length||!mic.length||mic.length>4096)throw Error('audio frame mismatch');
      const out=new Int16Array(mic.length);
      const n=mic.length,at=this.tail.length;
      const ref=new Float32Array(at+n);
      ref.set(this.tail);ref.set(render,at);this.tail.set(ref.subarray(n));
      let best=0,lag=-1,energy=0;
      // Cross-correlate decimated *observations* against all integer delays.
      // Recheck the delay periodically so a device change can re-lock.
      const step=8;
      for(let i=0;i<n;i+=step)energy+=mic[i]*mic[i];
      const scan=energy>1e-6 && (this.delay<0||this.age++%5===0);
      if(scan){
        let refPower=0;
        for(let i=0;i<ref.length;i+=4)refPower+=ref[i]*ref[i];
        if(refPower>1e-5){
          for(let d=0;d<=7680;d++){
            let dot=0,sq=0;
            for(let i=0;i<n;i+=step){
              const b=ref[at+i-d];
              dot+=mic[i]*b;sq+=b*b;
            }
            const corr=dot*dot/(energy*sq+1e-12);
            if(corr>best&&sq>1e-6){best=corr;lag=d}
          }
        }
        if(best>0.23){
          if(this.delay<0||Math.abs(this.delay-lag)>6){
            this.filter.fill(0);this.delay=lag;
          }
        }
      }
      let cross=0,sq=0;
      if(this.delay>=0)for(let i=0;i<n;i+=step){
        const b=ref[at+i-this.delay];cross+=mic[i]*b;sq+=b*b;
      }
      const coherence=cross*cross/(sq*energy+1e-12);
      const adapt=coherence>0.18;
      const f=this.filter, shift=Math.max(0,this.delay-8);
      let input=0,output=0;
      for(let i=0;i<n;i++){
        let y=mic[i];
        if(this.delay>=0&&sq>1e-7){
          let estimate=0,norm=1e-5;
          for(let k=0;k<f.length;k++){
            const v=ref[at+i-shift-k];
            estimate+=v*f[k];norm+=v*v;
          }
          y-=estimate;
          // Freeze coefficients during double-talk.
          if(adapt){
            const mu=0.45*y/norm;
            for(let k=0;k<f.length;k++)f[k]+=mu*ref[at+i-shift-k];
          }
        }
        input+=mic[i]*mic[i];output+=y*y;
        out[i]=Math.max(-32768,Math.min(32767,Math.round(y*32768)));
      }
      // Never replace clean audio with an amplified prediction error.
      if(output>input*1.02 || !Number.isFinite(output)){
        for(let i=0;i<n;i++)out[i]=Math.max(-32768,Math.min(32767,Math.round(mic[i]*32768)));
        if(output>input*2||!Number.isFinite(output)){this.delay=-1;this.filter.fill(0)}
      }
      return out;
    }
  }
  return {EchoCanceller};
});
