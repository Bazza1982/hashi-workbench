// Deterministic wire fixture; real disk/restart/browser behavior is tested separately.
import { createHash, randomUUID } from 'node:crypto';
export function savedSpeechFixture({ connectionId, onCreate, metadata = {}, storage = 'saved', audio = Buffer.from('OggS-react-voice') }) {
  const records = new Map(), temporaryRecords = new Map();
  const connection = () => typeof connectionId === 'function' ? connectionId() : connectionId;
  return (pathname, options = {}, search = '') => {
    const id = pathname.split('/').at(-1), query = new URLSearchParams(search);
    const statusRecord = [...records.values()].find(r => pathname.includes('/readings/' + r.id))
      || [...temporaryRecords.values()].find(r => pathname.includes('/speech/jobs/' + r.id));
    if (/^\/api\/agents\/[^/]+\/speech$/u.test(pathname)) {
      const body = JSON.parse(options.body), agent = pathname.split('/')[3], uuid = randomUUID();
      onCreate?.({ agentId:agent, ...body });
      const part = { index:0,media_type:'audio/ogg',size_bytes:audio.length,
        sha256:createHash('sha256').update(audio).digest('hex'),request_id:'speech-'+uuid,...metadata };
      const record = { version:1,id:uuid,agent,connection_id:connection(),source:body.source||{},reason:body.reason,
        state:'completed',partial:false,created_at:new Date().toISOString(),sort_key:uuid,
        preview:body.text,text_characters:body.text.length,parts:[part],total:1,
        performance:{requested:false,applied:false} };
      // F39: a server without reading storage negotiates temporary delivery instead
      // of failing, and reports it to the client.
      if (storage === 'degraded') {
        temporaryRecords.set(uuid, record);
        return Response.json({ ok:true, job_id:uuid, state:'running', protocol:'speech-parts-v1',
          storage_degraded:'speech_storage_unavailable' }, { status:202 });
      }
      records.set(uuid,record);
      return Response.json({ok:true,job_id:uuid,state:'running',protocol:'speech-parts-v1',reading:record},{status:202});
    }
    if (/\/speech\/readings$/u.test(pathname)) {
      return Response.json({ok:true,records:[...records.values()].filter(r=>r.agent===pathname.split('/')[3]
        && r.connection_id===connection()),next:null});
    }
    if (statusRecord && pathname.endsWith('/audio')) {
      const offset=Number(query.get('offset')||0);
      return new Response(audio.subarray(offset),{headers:{'X-Hashi-Audio-Offset':String(offset),
        'X-Hashi-Audio-Size':String(audio.length)}});
    }
    if (statusRecord && options.method==='DELETE') {
      records.delete(statusRecord.id);temporaryRecords.delete(statusRecord.id);return new Response(null,{status:204});
    }
    if (statusRecord && pathname.endsWith('/cancel')) return new Response(null,{status:204});
    if (statusRecord) return Response.json({ok:true,job_id:statusRecord.id,protocol:'speech-parts-v1',
      state:'completed',available:1,total:1,parts:query.get('from')==='1'?[]:statusRecord.parts,
      ...(temporaryRecords.has(statusRecord.id)?{}:{reading:statusRecord}),can_retry:false});
    return null;
  };
}
