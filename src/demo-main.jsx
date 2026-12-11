import React from 'react';
import { createRoot } from 'react-dom/client';
import DemoApp from './features/demo-mode/DemoApp.jsx';
import './design-system/tokens.generated.css';
import './styles.css';
import './design-system/components.generated.css';
import './design-system/patterns/chat-panel.css';
import './design-system/patterns/simple-mode.css';
import './features/demo-mode/demo.css';
// Deliberately no normal App, connection discovery, global telemetry or service worker.
createRoot(document.getElementById('root')).render(<DemoApp />);
