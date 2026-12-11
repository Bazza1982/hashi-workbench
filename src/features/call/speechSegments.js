// Adaptive acoustic admission: the slowly moving idle baseline is
// combined with local speech probability, so steady room noise never becomes
// a turn and a spoken syllable cannot train its own rejection threshold.
export function createSpeechSegments({initialNoise=.0005,freezeNoise=false,onNoise=()=>{},onSpeechStart=()=>{},
  preRollFrames=8,onsetFrames=3,startProbability=.5,continueProbability=.35,
  minimumSpeechRms=.0005,noiseMultiplier=1.25}={}) {
  const frameMs=32,silenceFrames=25;
  let preRoll=[],chunks=[],candidate=0,heard=false,silent=0,count=0,noise=initialNoise;
  return {
    feed(audio,probability,{freezeNoiseForFrame=false}={}) {
      let square=0;for(const value of audio)square+=value*value;
      const rms=Math.sqrt(square/audio.length);
      const floor=Math.max(minimumSpeechRms,Math.min(.003,noise*noiseMultiplier));
      const speech=rms>=floor && probability>=(heard ? continueProbability : startProbability);
      // Track only rejected sound; a spoken syllable cannot raise its own gate.
      if(!speech && !freezeNoise && !freezeNoiseForFrame){noise=noise*.96+rms*.04;onNoise(noise);}
      if(!heard) {
        preRoll.push(audio);if(preRoll.length>preRollFrames)preRoll.shift();
        candidate=speech?candidate+1:0;
        if(candidate<onsetFrames)return null;
        heard=true;chunks=preRoll;preRoll=[];count=chunks.length;onSpeechStart({rms,noise});
      } else {chunks.push(audio);count++;}
      silent=speech?0:silent+1;
      if(silent>=silenceFrames || count*frameMs>=59800)return this.finish();
      return null;
    },
    finish() {
      const result=heard?chunks:null;
      preRoll=[];chunks=[];candidate=0;heard=false;silent=0;count=0;
      return result;
    },
  };
}
