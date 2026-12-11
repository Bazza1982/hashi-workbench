import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CodeBlock } from '../chat-panel/CodeBlock.jsx';

// Public wrapper around the same Markdown library and inert code block. Attachment
// metadata is projected by HASHI; local paths, digests and raw bytes never enter it.
export function publicHref(value) {
  try {
    const u = new URL(value);
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password ||
        !u.hostname.includes('.') || /(?:\.local|\.internal)$/.test(u.hostname) ||
        /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(u.hostname)) return '';
    return u.href;
  } catch { return ''; }
}
export const DemoMessage = memo(function DemoMessage({ message, text }) {
  return <article className={`msg ${message.role}`} data-message-key={message.message_id} aria-label={message.role === 'user' ? text.you : text.assistant}>
    {!!message.attachments?.length && <div className="msg-attachment-list">
      {message.attachments.map(attachment => <span className="msg-attachment" key={attachment.attachment_id}>
        {attachment.previewUrl && <img className="msg-attachment-preview" src={attachment.previewUrl} alt={attachment.filename} />}
        <span className="msg-attachment-kind">{attachment.modality === 'image' ? text.image : text.file}</span>
        <strong className="msg-attachment-name">{attachment.filename}</strong>
      </span>)}
    </div>}
    {message.role === 'user' ? <div className="demo-user-text">{message.text}</div> :
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={publicHref} components={{
        a: ({ node, href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
        img: ({ alt }) => <span>{alt || ''}</span>,
        pre: ({ node }) => {
          const code = node.children.find(child => child.tagName === 'code');
          const cls = code?.properties?.className?.find(name => name.startsWith('language-'));
          return <CodeBlock code={(code?.children || []).map(child => child.value || '').join('')} language={cls?.slice(9) || ''} ui={text} />;
        },
      }}>{message.text}</ReactMarkdown>}
  </article>;
});
