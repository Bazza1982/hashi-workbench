/**
 * Painted-contrast probe, evaluated inside the page (Playwright serialises this
 * function, so it must not close over module scope).
 *
 * It walks every visible label under `.app` - a label being an element that
 * paints its *own* text, not only a childless one, so a button that shows
 * `<svg/>HASHI4` is measured instead of skipped - and compares its computed
 * colour with the colour actually painted behind it. Translucent tokens are
 * flattened onto their opaque ancestor instead of being dropped, and
 * `color-mix()` surfaces (which Chromium computes as `color(srgb ...)`) are
 * parsed rather than silently treated as "no background": reading the wrong
 * background is how a white-on-white control passes a contrast probe.
 */
export function surfaceContrast(threshold = 4.5) {
  // Chromium answers computed colours as `rgb()/rgba()` or, for color-mix(),
  // as `color(srgb r g b / a)` with 0..1 float channels.
  const parse = (value) => {
    const text = String(value).trim();
    const fn = text.match(/^rgba?\(([^)]+)\)$/i);
    if (fn) {
      const parts = fn[1].replace(/\//g, ' ').split(/[,\s]+/).filter(Boolean);
      if (parts.length < 3) return null;
      const channel = (token) => (/^[\d.]+%$/.test(token) ? Number(token.slice(0, -1)) * 2.55 : Number(token));
      const alpha = parts.length > 3 ? (parts[3].endsWith('%') ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3])) : 1;
      const [r, g, b] = [channel(parts[0]), channel(parts[1]), channel(parts[2])];
      return [r, g, b, alpha].every(Number.isFinite) ? { r, g, b, a: alpha } : null;
    }
    const mixed = text.match(/^color\(\s*srgb\s+([^)]+)\)$/i);
    if (mixed) {
      const parts = mixed[1].replace(/\//g, ' ').split(/\s+/).filter(Boolean);
      if (parts.length < 3) return null;
      const channel = (token) => (/^[\d.]+%$/.test(token) ? Number(token.slice(0, -1)) / 100 : Number(token)) * 255;
      const alpha = parts.length > 3 ? Number(parts[3]) : 1;
      const [r, g, b] = [channel(parts[0]), channel(parts[1]), channel(parts[2])];
      return [r, g, b, alpha].every(Number.isFinite) ? { r, g, b, a: alpha } : null;
    }
    return null;
  };
  const channel = (value) => {
    const srgb = value / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const luminance = ({ r, g, b }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const ratio = (first, second) => {
    const one = luminance(first);
    const two = luminance(second);
    return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
  };
  const blend = (top, bottom) => {
    const alpha = top.a + bottom.a * (1 - top.a);
    const mix = (key) => (top[key] * top.a + bottom[key] * bottom.a * (1 - top.a)) / alpha;
    return { r: mix('r'), g: mix('g'), b: mix('b'), a: alpha };
  };
  const paintedBackground = (element) => {
    const layers = [];
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const colour = parse(getComputedStyle(node).backgroundColor);
      if (!colour || colour.a === 0) continue;
      layers.push(colour);
      if (colour.a >= 0.999) break;
    }
    let base = layers.pop() || parse(getComputedStyle(document.body).backgroundColor)
      || { r: 255, g: 255, b: 255, a: 1 };
    if (base.a < 0.999) base = blend(base, { r: 255, g: 255, b: 255, a: 1 });
    while (layers.length) base = blend(layers.pop(), base);
    return base;
  };
  // Text an element paints itself. A button whose label sits next to an icon is
  // exactly the case the old leaf-only walk skipped.
  const ownText = (element) => Array.from(element.childNodes)
    .filter((node) => node.nodeType === 3)
    .map((node) => node.textContent)
    .join('')
    .trim();
  const describe = (element) => {
    const classes = String(element.className || '').trim().replace(/\s+/g, '.');
    return `${element.tagName.toLowerCase()}${classes ? `.${classes}` : ''}`;
  };
  const paint = (colour) => `rgb(${Math.round(colour.r)}, ${Math.round(colour.g)}, ${Math.round(colour.b)})`;

  const surface = document.querySelector('.app');
  if (!surface) return { error: 'the app surface did not mount' };
  const failures = [];
  let measured = 0;
  for (const element of [surface, ...surface.querySelectorAll('*')]) {
    // Vector graphics paint through `fill`, not `color`, so an icon is not a label.
    if (element.closest('svg')) continue;
    const text = ownText(element);
    if (!text) continue;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
    if (!element.getClientRects().length) continue;
    // A disabled control is exempt from contrast minimums (WCAG 1.4.3) and is
    // deliberately painted as unavailable, so it is not a defect to report.
    if (element.matches(':disabled') || element.closest('[aria-disabled="true"]')) continue;
    let foreground = parse(style.color);
    if (!foreground || foreground.a === 0) continue;
    const background = paintedBackground(element);
    if (foreground.a < 0.999) foreground = blend(foreground, background);
    measured += 1;
    const score = ratio(foreground, background);
    if (score >= threshold) continue;
    failures.push({
      element: describe(element),
      text: text.slice(0, 40),
      color: style.color,
      background: paint(background),
      ratio: +score.toFixed(2),
    });
  }

  const pressed = surface.querySelector('[aria-pressed="true"]');
  const selected = pressed ? (() => {
    const label = pressed.querySelector('.hashi-diagnostics-target-name') || pressed;
    const background = paintedBackground(pressed);
    return {
      element: describe(pressed),
      color: getComputedStyle(label).color,
      background: paint(background),
      ratio: +ratio(parse(getComputedStyle(label).color) || { r: 0, g: 0, b: 0, a: 1 }, background).toFixed(2),
    };
  })() : null;

  return {
    themeClass: Array.from(document.querySelectorAll('.app')).map((element) => element.className).join(' '),
    measured,
    failures,
    selected,
  };
}
