/* Downsample while capturing; speech classification belongs to cloud STT. */
class CallPcmCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buffer=new Float32Array(512);this.offset=0;this.sum=0;this.weight=0; }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (input) for (const value of input) {
      let remaining=1;
      while(remaining>0) {
        const take=Math.min(remaining,sampleRate/16000-this.weight);
        this.sum+=value*take;this.weight+=take;remaining-=take;
        if(this.weight+1e-8>=sampleRate/16000) {
          this.buffer[this.offset++]=this.sum/this.weight;this.sum=0;this.weight=0;
          if(this.offset===512) {
            this.port.postMessage(this.buffer,[this.buffer.buffer]);this.buffer=new Float32Array(512);this.offset=0;
          }
        }
      }
    }
    return true;
  }
}
registerProcessor('hashi-call-pcm', CallPcmCapture);
