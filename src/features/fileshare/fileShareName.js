// Rename edits the display basename only. Preserve the original suffix and its
// casing, including common compound archive extensions. Dotfiles have no suffix.
export function splitFileShareName(name) {
  const value=String(name || '');
  const compound=value.match(/\.(?:tar\.(?:gz|bz2|xz|zst|br)|d\.ts)$/i);
  const dot=compound ? compound.index : value.lastIndexOf('.');
  return dot>0 && dot<value.length-1
    ? {basename:value.slice(0,dot),extension:value.slice(dot)}
    : {basename:value,extension:''};
}

export function renamedFileShareName(original,entered) {
  const {extension}=splitFileShareName(original);
  let basename=String(entered || '').trim();
  // Pasting the complete existing filename must not double its suffix.
  if(extension && basename.toLowerCase().endsWith(extension.toLowerCase())) {
    basename=basename.slice(0,-extension.length).trim();
  }
  if(!basename || ['.','..'].includes(basename)) return '';
  return basename+extension;
}
