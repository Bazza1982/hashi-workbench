import React from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import '../../src/design-system/patterns/canvas-mode.css';
import CanvasMode from '../../src/features/canvas-mode/CanvasMode.jsx';

window.fixture = { ready: true };
createRoot(document.getElementById('root')).render(
  <CanvasMode
    agents={[{id:'test-agent',name:'Test agent',displayName:'Test agent',online:true,isActive:true}]}
    language="en"
    theme="light"
    hashi={{active_connection:'test'}}
    connectionId="test"
    connectionScope="isolated-test"
  />,
);
