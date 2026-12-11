import { useEffect } from 'react';

function FeedbackBanner({ banner, onDismiss, text }) {
  useEffect(() => {
    if (banner.persistent) return undefined;
    const timer = window.setTimeout(() => onDismiss(banner.id), 6000);
    return () => window.clearTimeout(timer);
  }, [banner.id, banner.persistent, onDismiss]);

  return (
    <article className={`feedback-banner is-${banner.tone || 'information'}`} role={banner.tone === 'danger' ? 'alert' : 'status'}>
      <div className="feedback-banner-copy">
        <strong>{banner.title}</strong>
        {banner.body ? <span>{banner.body}</span> : null}
      </div>
      {banner.action ? (
        <button type="button" data-ui-variant="secondary" onClick={() => banner.action()}>{banner.actionLabel || text.open}</button>
      ) : null}
      <button type="button" className="feedback-banner-dismiss" data-ui-variant="quiet"
        onClick={() => onDismiss(banner.id)} aria-label={text.dismiss}>×</button>
    </article>
  );
}

export default function FeedbackBannerHost({ banners, onDismiss, text }) {
  if (!banners.length) return null;
  return (
    <aside className="feedback-banner-host" aria-label={text.title} aria-live="polite">
      {banners.slice(-3).map((banner) => (
        <FeedbackBanner key={banner.id} banner={banner} onDismiss={onDismiss} text={text} />
      ))}
    </aside>
  );
}
