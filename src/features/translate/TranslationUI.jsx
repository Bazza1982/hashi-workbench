import { translateText } from './translateText.js';
import { serviceSetupText } from '../call/serviceSetupText.js';

export function TranslationIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 5h11M8 3v2M5 8c1.5 4 4 6 7 7M12 5c-.8 5-4 9-9 11M13 21l4-10 4 10M14.5 18h5"/>
  </svg>;
}
export function TranslationButton({language='en',available=false,active=false,busy=false,onOpen}) {
  const t=translateText(language);
  const label=active?t.returnCall:'/translate · '+serviceSetupText(language).title;
  return <button type="button" className="live-call-button" data-ui-variant="quiet"
    data-translate-entry="true" aria-label={label} title={label}
    onClick={()=>void onOpen?.()}><TranslationIcon/><span className="live-call-visually-hidden">{label}</span></button>;
}
