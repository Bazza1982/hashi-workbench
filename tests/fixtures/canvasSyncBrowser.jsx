import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/canvas-mode.css';
import CanvasMode from '../../src/features/canvas-mode/CanvasMode.jsx';

function Fixture() {
  const [connectionId, setConnectionId] = useState('');
  useEffect(() => {
    const update = (event) => setConnectionId(event.detail);
    window.addEventListener('test-connection', update);
    return () => window.removeEventListener('test-connection', update);
  }, []);
  return <CanvasMode
    agents={[]}
    language="en"
    theme="light"
    hashi={{ active_connection: connectionId }}
    connectionId={connectionId}
    connectionScope={connectionId}
  />;
}

createRoot(document.getElementById('root')).render(<Fixture />);
