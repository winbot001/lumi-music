// SPDX-License-Identifier: MIT
// The worklet has no audible output. Its two inputs share the same clock.
class LumiCapture extends AudioWorkletProcessor {
  constructor(){
    super();this.phase=0;this.count=0;this.a=0;this.b=0;
    this.m=new Float32Array(1280);this.r=new Float32Array(1280);this.i=0;
    this.port.onmessage=e=>{
      if(e.data==='flush'){this.flush();this.port.postMessage({end:true})}
    };
  }
  flush(){
    if(!this.i)return;
    const mic=this.m.slice(0,this.i),ref=this.r.slice(0,this.i);
    this.port.postMessage({mic,ref},[mic.buffer,ref.buffer]);this.i=0;
  }
  process(inputs){
    const m=inputs[0]?.[0],r=inputs[1]||[];
    if(!m)return true;
    for(let j=0;j<m.length;j++){
      let b=0;
      for(let k=0;k<r.length;k++)b+=r[k][j]||0;
      this.a+=m[j];this.b+=b/(r.length||1);this.count++;
      this.phase+=16000;
      if(this.phase>=sampleRate){
        this.m[this.i]=this.a/this.count;this.r[this.i]=this.b/this.count;
        this.i++;this.phase-=sampleRate;this.a=this.b=this.count=0;
        if(this.i===1280)this.flush();
      }
    }
    return true;
  }
}
registerProcessor('lumi-capture',LumiCapture);
