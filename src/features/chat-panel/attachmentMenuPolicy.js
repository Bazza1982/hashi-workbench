export function attachmentMenuKinds(nativePaths) {
  return nativePaths
    ? Object.freeze(['upload', 'file', 'folder', 'snapshot'])
    : Object.freeze(['upload']);
}

export function attachmentTriggerLabel({ nativePaths, mobileComposer, ui }) {
  if (!mobileComposer) return ui.attachmentMenuLabel;
  return nativePaths ? ui.attachPathTitle : ui.uploadFiles;
}
