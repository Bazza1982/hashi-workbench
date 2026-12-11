import './call.css';

// A call entry opened from the attachment menu closes that menu before the
// entrance answers, so a refusal has to survive on the composer itself.
export default function CallEntryNote({ text }) {
  if (!text) return null;
  return <div className="chat-call-entry-note" role="status">{text}</div>;
}
