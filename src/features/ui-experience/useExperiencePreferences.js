import { useCallback, useEffect, useState } from 'react';
import {
  EXPERIENCE_PREFERENCES_EVENT,
  EXPERIENCE_PREFERENCES_KEY,
  normalizeExperiencePreferences,
  readExperiencePreferences,
  writeExperiencePreferences,
} from './experiencePreferences.js';

export function useExperiencePreferences() {
  const [preferences, setPreferences] = useState(readExperiencePreferences);

  useEffect(() => {
    const onLocalChange = (event) => setPreferences(normalizeExperiencePreferences(event.detail));
    const onStorage = (event) => {
      if (event.key === EXPERIENCE_PREFERENCES_KEY) setPreferences(readExperiencePreferences());
    };
    window.addEventListener(EXPERIENCE_PREFERENCES_EVENT, onLocalChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(EXPERIENCE_PREFERENCES_EVENT, onLocalChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const updatePreferences = useCallback((patch) => {
    const next = writeExperiencePreferences(patch);
    setPreferences(next);
    return next;
  }, []);

  return { preferences, updatePreferences };
}
