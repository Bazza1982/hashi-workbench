import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/canvas-mode.css';
import CanvasMode from '../../src/features/canvas-mode/CanvasMode.jsx';

const theme = new URLSearchParams(location.search).get('theme') || 'dark';

createRoot(document.getElementById('root')).render(
  <div className={`app theme-${theme}`} style={{ height: '100vh', display: 'flex' }}>
    <CanvasMode
      agents={[]}
      language="en"
      theme={theme}
      hashi={{ active_connection: 'test' }}
      connectionId="test"
      connectionScope="test"
    />
  </div>,
);
window.fixture = { ready: true };
