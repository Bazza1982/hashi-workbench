// Playback batches are distinct from the provider's qualified inference pieces.
// Units approximate 0.2 s of speech: a Han/kana character, or half a word in
// spaced/word-segmentable languages. No substring is dropped or rewritten.
const words = new Intl.Segmenter(undefined, { granularity: 'word' });
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function measurements(text) {
  const marks = [{ offset: 0, units: 0 }];
  let units = 0;
  for (const word of words.segment(text)) {
    if (word.isWordLike) {
      const count = [...word.segment].filter(c => eastAsian.test(c)).length;
      units += count || Math.max(2, [...word.segment].length / 3);
    }
    marks.push({ offset: word.index + word.segment.length, units });
  }
  return marks;
}
export function speechUnits(text) { return measurements(String(text)).at(-1).units; }

export function* speechPlaybackParts(text) {
  text = String(text);
  if (!text) return;
  const measures = measurements(text);
  const weight = offset => {
    let lo = 0, hi = measures.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (measures[mid].offset <= offset) lo = mid; else hi = mid - 1;
    }
    const a = measures[lo], b = measures[lo + 1];
    return b && b.offset > a.offset
      ? a.units + (b.units - a.units) * (offset - a.offset) / (b.offset - a.offset) : a.units;
  };
  const total = measures.at(-1).units;
  const ends = [...sentences.segment(text)].map(s => s.index + s.segment.length);
  const paragraphs = [...text.matchAll(/\r?\n+/gu)].map(m => m.index + m[0].length);
  const clauses = [...text.matchAll(/[，,；;：:]\s*/gu)].map(m => m.index + m[0].length);
  const safe = [...graphemes.segment(text)].map(s => s.index + s.segment.length);
  const lower = (list, threshold, metric = weight) => {
    let lo=0,hi=list.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(metric(list[mid])<threshold)lo=mid+1;else hi=mid;}
    return lo;
  };
  let start = 0, index = 0, logical = 0;
  while (start < text.length) {
    const target = index === 0 ? 130 : index === 1 ? 250 : 500;
    const base = weight(start), remaining = total - base;
    let end = text.length;
    if (remaining > target * 1.2) {
      const candidates = list => {
        const lo=lower(list,base+target*0.8),hi=lower(list,base+target*1.2+0.000001);
        return list.slice(lo,hi).filter(n=>n>start);
      };
      const near = list => list.sort((a,b) => Math.abs(weight(a)-base-target)-Math.abs(weight(b)-base-target))[0];
      end = near(candidates(paragraphs)) || near(candidates(ends));
      // Prefer a complete sentence even if it modestly exceeds the soft range.
      if (!end) {
        const sentence=ends[lower(ends,base+target)];
        if(sentence>start && weight(sentence)-base<=target*1.5)end=sentence;
      }
      if (!end) end = near(candidates(clauses));
      if (!end) {
        const boundary = measures[lower(measures,base+target,m=>m.units)];
        const proposed = boundary?.offset ?? text.length;
        // A long unbroken word still needs a bounded request. Use graphemes.
        end = weight(proposed)-base > target*1.5
          ? safe[lower(safe,base+target)] : proposed;
      }
      end ||= text.length;
      // Attach closing marks and whitespace to the preceding sentence.
      const suffix = /^[”’"'）)\]】。，、！？!?；;\s]+/u.exec(text.slice(end));
      if (suffix) end += suffix[0].length;
    }
    if (end <= start) throw new Error('speech_text_invalid');
    const units = weight(end)-base;
    yield { text: text.slice(start,end), index, start, end, units,
      logicalIndex: total <= 600 ? 0 : logical };
    start = end;
    index += 1;
    if (index >= 2) logical += 1;
  }
}
