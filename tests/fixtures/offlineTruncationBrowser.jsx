import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatTranscript } from '../../src/features/chat-panel/AgentPanel.jsx';
import { getChatExperienceText } from '../../src/features/chat-mode/chatExperienceText.js';
import { makeOfflineSnapshot, offlineReadViewFromRows } from '../../src/features/offline-read/offlineReadPolicy.js';

const row = makeOfflineSnapshot({
  scope:'scope', connectionId:'test', agent:{id:'test-agent'},
  state:{sessionId:'session',contextGeneration:1,olderHistoryComplete:false,
    messages:[{role:'assistant',messageRef:'message',content:'Offline message '+ 'x'.repeat(200001)}]},
});
const state = offlineReadViewFromRows([row]).stateMap['test-agent'];
const ui = {...getChatExperienceText('en'),chatMessageLocale:'en',chatTimeUnknown:'Unknown',you:'You'};
window.fixture = { ready:true, state };
createRoot(document.getElementById('root')).render(
  <ChatTranscript agentId="test-agent" displayName="Test agent" messages={state.messages}
    sessionId={state.sessionId} contextGeneration={state.contextGeneration} ui={ui}
    olderHistoryStatus={state.olderHistoryStatus} olderHistoryComplete={state.olderHistoryComplete}
    hasTranscriptSnapshot readOnly />
);
