import { useEffect, useState } from 'react';

// Scope dismissal to one occurrence. A new recording or request owns its own timer.
export function useComposerNotice(key, temporary = false) {
  const [dismissed, setDismissed] = useState(null);
  useEffect(() => {
    setDismissed(null);
    if (!key || !temporary) return;
    const timer = setTimeout(() => setDismissed(key), 3000);
    return () => clearTimeout(timer);
  }, [key, temporary]);
  return { visible: Boolean(key) && dismissed !== key, dismiss: () => setDismissed(key) };
}
