import { createContext, useContext, useMemo } from 'react';
const CommandMenuContext = createContext(null);
export function CommandMenuProvider({ connectionId, language, onAction, children }) {
  const value = useMemo(() => ({ connectionId, language, onAction }), [connectionId, language, onAction]);
  return <CommandMenuContext.Provider value={value}>{children}</CommandMenuContext.Provider>;
}
export function useCommandMenuContext() { return useContext(CommandMenuContext); }
