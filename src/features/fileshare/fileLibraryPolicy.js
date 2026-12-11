export const libraryQuery=filters=>'?filter='+encodeURIComponent(JSON.stringify(filters));
const day=(date,delta=0)=>{const value=new Date(date.getFullYear(),date.getMonth(),date.getDate()+delta);return value;};
export function libraryDateRange(preset,now=new Date()) {
  const today=day(now),end=day(now,1);let start=today;
  if(preset==='yesterday'){start=day(now,-1);end.setTime(today.getTime());}
  else if(preset==='last7')start=day(now,-6);
  else if(preset==='lastWeek'){const monday=day(now,-((now.getDay()+6)%7));start=day(monday,-7);end.setTime(monday.getTime());}
  else if(preset==='thisMonth')start=new Date(now.getFullYear(),now.getMonth(),1);
  else if(preset!=='today')return {};
  return {from:start.toISOString(),to:end.toISOString()};
}
/** Conservative, visible interpretation. Unrecognised language remains literal search text. */
export function interpretLibraryQuery(raw,{agents=[],now=new Date()}={}) {
  let q=String(raw).trim();const filters={},chips=[],ambiguities=[];
  const take=(pattern,key,value,label)=>{if(pattern.test(q)){q=q.replace(pattern,' ').trim();Object.assign(filters,value);chips.push({key,label});}};
  for(const [pattern,value,label] of [[/上周|上週|last week|先週/iu,'lastWeek','lastWeek'],[/昨天|yesterday|昨日/iu,'yesterday','yesterday'],[/今天|today|今日/iu,'today','today'],[/近七天|最近7天|最近七天|last 7 days|過去7日/iu,'last7','last7']])take(pattern,'date',libraryDateRange(value,now),label);
  for(const [pattern,kind] of [[/视频|影片|videos?|ビデオ/iu,'video'],[/录音|錄音|音频|音訊|audio|recordings?|録音/iu,'audio'],[/照片|图片|圖片|photos?|images?|画像/iu,'image'],[/\bpdf\b/iu,'pdf']])take(pattern,'kind',{kind},kind);
  take(/(?:我|用户|用戶)发(?:出|给)?(?:的)?|(?:我|使用者)傳送(?:的)?|I sent|sent to/iu,'direction',{direction:['sent']},'sent');
  take(/发来(?:的)?|發來(?:的)?|sent by|received from|送られた/iu,'direction',{direction:['received']},'received');
  q=q.replace(/^(?:请|請)?(?:帮我|幫我)?(?:找出|查找|找|検索して|find)\s*/iu,'');
  take(/收藏|favorites?|お気に入り/iu,'favorite',{favorite:true},'favorites');
  const found=agents.filter(agent=>agent.name&&q.toLocaleLowerCase().includes(agent.name.toLocaleLowerCase()));
  const byName=new Map();for(const agent of found){const key=agent.name.toLocaleLowerCase();byName.set(key,[...(byName.get(key)||[]),agent]);}
  if(byName.size===1){const rows=[...byName.values()][0];if(rows.length===1){filters.agent_identity=[rows[0].id];q=q.replace(new RegExp(rows[0].name.replace(/[.*+?^$()|[\]\\]/g,'\\$&'),'iu'),' ').trim();chips.push({key:'agent_identity',label:rows[0].name});}else ambiguities.push(rows[0].name);}
  else if(byName.size>1)ambiguities.push(...[...byName.values()].map(rows=>rows[0].name));
  if(chips.length)q=q.replace(/(?:^|\s)(?:的|の|from|by)(?=\s|$)/giu,' ');
  filters.q=q.replace(/\s+/g,' ').trim();
  return {filters,chips,ambiguities};
}
export function libraryGroups(files,group='none') {
  const groups=new Map();
  for(const file of files) {const key=group==='agent'?(file.origins?.[0]?.agent_name||'manual'):group==='kind'?file.preview_kind:group==='date'?String(file.event_at||file.created_at||'').slice(0,10):'';
    if(!groups.has(key))groups.set(key,[]);groups.get(key).push(file);}
  return [...groups].map(([key,rows])=>({key,files:rows}));
}
export function splitLibraryDownloads(files,maxFiles,maxBytes) {
  const batches=[];let batch=[],bytes=0;
  for(const file of files) {if(!file.available||file.size>maxBytes){if(batch.length){batches.push(batch);batch=[];bytes=0;}batches.push([file]);continue;}
    if(batch.length>=maxFiles||bytes+file.size>maxBytes){batches.push(batch);batch=[];bytes=0;}batch.push(file);bytes+=file.size;}
  if(batch.length)batches.push(batch);return batches;
}
export function libraryCellAddress(row,column) {let name='';for(let value=column+1;value;value=Math.floor((value-1)/26))name=String.fromCharCode(65+(value-1)%26)+name;return name+(row+1);}
export function libraryLocatorLabel(locator={}) {
  if(locator.kind==='time') {const value=Math.floor(locator.start||0);return Math.floor(value/60)+':'+String(value%60).padStart(2,'0');}
  if(locator.kind==='cell')return (locator.sheet||'')+'!'+(locator.cell||'');
  if(locator.kind==='page'||locator.kind==='slide')return String(locator.page||1);
  return locator.entry||'';
}
