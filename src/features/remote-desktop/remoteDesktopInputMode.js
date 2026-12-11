// Which control row the floating panel carries. Phones and touch-only
// devices keep the on-screen mouse buttons; a desktop browser gets the
// one-click quick-action row instead. A touchscreen laptop that also has a
// trackpad or mouse reports a fine pointer, so it counts as desktop - that is
// the machine this split was asked for.
export function resolveTouchControls({ mobile = false, finePointer = true } = {}) {
  if (mobile === true) return true;
  return finePointer === false;
}
