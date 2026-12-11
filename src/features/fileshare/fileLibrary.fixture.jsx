import React from 'react';
import {createRoot} from 'react-dom/client';
import FileShareMode from './FileShareMode.jsx';
window.libraryTest={drafts:[],canvases:[],sends:0,inputs:[]};
document.addEventListener('change',event=>{if(event.target.type==='file')window.libraryTest.inputs.push([...event.target.files].map(file=>({name:file.name,size:file.size,lastModified:file.lastModified})));},true);
const query=new URLSearchParams(location.search);
const language=query.get('language')||'en';
const switching=query.get('scope')==='1';
function Root(){
  const [connectionId,setConnectionId]=React.useState(switching?(query.get('connection')||undefined):undefined);
  React.useEffect(()=>{if(!switching)return;const on=event=>setConnectionId(event.detail||undefined);window.addEventListener('workbench-test:connection',on);return()=>window.removeEventListener('workbench-test:connection',on);},[]);
  return <FileShareMode language={language} agents={[{id:'alice',name:'Alice'}]} connectionId={connectionId} onBack={()=>{}}
    onSendToAgent={async(files,agent)=>window.libraryTest.drafts.push({agent,files:(Array.isArray(files)?files:[files]).map(file=>file.file_id)})}
    onSendToCanvas={async files=>window.libraryTest.canvases.push((Array.isArray(files)?files:[files]).map(file=>file.file_id))}/>;
}
createRoot(document.getElementById('root')).render(<Root/>);
