// Adaptive acoustic admission: the slowly moving idle baseline is
// combined with local speech probability, so steady room noise never becomes
// a turn and a spoken syllable cannot train its own rejection threshold.
// The baseline follows the room with two rates (faster down, gentler up) so
// quiet and loud environments are both tracked without a hard energy ceiling
// turning noisy rooms into false turns.
export function createSpeechSegments({initialNoise=.0005,freezeNoise=false,onNoise=()=>{},onSpeechStart=()=>{},
  preRollFrames=8,onsetFrames=3,startProbability=.5,continueProbability=.35,
  minimumSpeechRms=.0005,noiseMultiplier=1.25,maxNoiseFloor=.15,
  downRate=.12,upRate=.04}={}) {
  const frameMs=32,silenceFrames=25;
  let preRoll=[],chunks=[],candidate=0,heard=false,silent=0,count=0,noise=initialNoise;
  return {
    feed(audio,probability,{freezeNoiseForFrame=false,allowSlowUpdate=false}={}) {
      if(!audio?.length)return null;
      let square=0;for(const value of audio)square+=value*value;
      const rms=Math.sqrt(square/audio.length);
      if(!Number.isFinite(rms))return null;
      const prob=Number.isFinite(probability)?probability:0;
      const floor=Math.max(minimumSpeechRms,Math.min(maxNoiseFloor,noise*noiseMultiplier));
      const speech=rms>=floor && prob>=(heard ? continueProbability : startProbability);
      // Track only rejected sound; a spoken syllable cannot raise its own gate.
      if(!speech && !freezeNoise && !freezeNoiseForFrame){
        const rate=rms<noise?downRate:upRate;
        noise=noise*(1-rate)+rms*rate;onNoise(noise);
      } else if(allowSlowUpdate && !speech && prob<.25){
        // During barge-in playback pauses, allow slow baseline adaptation so
        // walking into a louder or quieter room does not leave a stale floor.
        const rate=rms<noise?.04:.02;
        noise=noise*(1-rate)+rms*rate;onNoise(noise);
      }
      if(!heard) {
        preRoll.push(audio);if(preRoll.length>preRollFrames)preRoll.shift();
        if(speech)candidate++;
        else if(candidate>0)candidate=Math.max(0,candidate-1);
        if(candidate<onsetFrames)return null;
        heard=true;chunks=preRoll;preRoll=[];count=chunks.length;onSpeechStart({rms,noise});
      } else {chunks.push(audio);count++;}
      silent=speech?0:silent+1;
      if(silent>=silenceFrames || count*frameMs>=59800)return this.finish();
      return null;
    },
    confirmFromPreRoll(keepFrames) {
      if(heard)return;
      heard=true;
      chunks=keepFrames>0?preRoll.slice(-keepFrames):preRoll.slice();
      preRoll=[];candidate=0;silent=0;count=chunks.length;
      onSpeechStart({rms:0,noise});
    },
    currentNoise() { return noise; },
    finish() {
      const result=heard?chunks:null;
      preRoll=[];chunks=[];candidate=0;heard=false;silent=0;count=0;
      return result;
    },
  };
}
