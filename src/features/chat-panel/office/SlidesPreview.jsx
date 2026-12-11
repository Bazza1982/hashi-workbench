import { useEffect, useState } from 'react';

import { slidesFromPptx } from './parseSlides.js';

export default function SlidesPreview({ buffer, labels, onFailure }) {
  const [slides, setSlides] = useState(null);
  useEffect(() => {
    let live = true;
    slidesFromPptx(buffer)
      .then((parsed) => { if (live) setSlides(parsed); })
      .catch(() => { if (live) onFailure('office_parse_failed'); });
    return () => { live = false; };
  }, [buffer, onFailure]);
  if (!slides) {
    return (
      <p className="attachment-office-status" role="status">
        {labels.attachmentViewerParsing || 'Preparing preview…'}
      </p>
    );
  }
  if (!slides.length) {
    return (
      <p className="attachment-office-status" role="status">
        {labels.attachmentViewerOfficeEmpty || 'This document has no readable text.'}
      </p>
    );
  }
  return (
    <ol className="attachment-office-slides">
      {slides.map((slide) => (
        <li key={slide.number} className="attachment-office-slide">
          <span className="attachment-office-slide-number">{slide.number}</span>
          {slide.lines.length ? slide.lines.map((line, index) => (
            <p key={index} className={index === 0 ? 'is-title' : ''}>{line}</p>
          )) : (
            <p className="attachment-office-status">
              {labels.attachmentViewerOfficeEmpty || 'This document has no readable text.'}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}