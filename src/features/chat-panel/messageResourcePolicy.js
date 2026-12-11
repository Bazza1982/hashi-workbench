import chatResourcePolicy from '../../../electron/chat_resource_policy.mjs';

// Copy the admitted source text, never URL.href or a decoded filesystem path.
export function copyableResource(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  return chatResourcePolicy.normalizeResourceRef(value) ? value : null;
}

export function resourceTextParts(value) {
  const parts = [];
  for (const line of String(value || '').split(/(\r?\n)/u)) {
    if (!line || /^\r?\n$/u.test(line)) { parts.push(line); continue; }
    const trimmed = line.trim();
    if (copyableResource(trimmed) && (!/^https?:/iu.test(trimmed) || !/\s/u.test(trimmed))) {
      const start = line.indexOf(trimmed);
      parts.push(line.slice(0, start), { target: trimmed }, line.slice(start + trimmed.length));
      continue;
    }
    // Spaces may belong to a Windows path. Only complete lines, inline code
    // and explicit links establish their boundaries; never copy a plausible
    // prefix when unstructured text continues after whitespace.
    const pattern = /(?:https?:\/\/|[A-Za-z]:[\\/]|\\\\)[^\s<>"|]+/giu;
    let cursor = 0;
    for (const match of line.matchAll(pattern)) {
      if (match.index && /[\p{L}\p{N}_]/u.test(line[match.index - 1])) continue;
      if (!/^https?:/iu.test(match[0])
          && /^\s+\S/u.test(line.slice(match.index + match[0].length))) continue;
      const target = match[0].replace(/[),.;!?\]}，。；！？）]+$/u, '');
      if (!copyableResource(target)) continue;
      parts.push(line.slice(cursor, match.index), { target });
      cursor = match.index + target.length;
    }
    parts.push(line.slice(cursor));
  }
  return parts.filter(part => part !== '');
}

/** Preserve link targets before remark/HTML URL encoding; raw HTML is not enabled. */
export function preserveMessageResources() {
  return (tree, file) => {
    const source = String(file.value || '');
    const definitions = new Map();
    const collect = node => {
      if (node.type === 'definition') definitions.set(node.identifier, node.url);
      for (const child of node.children || []) collect(child);
    };
    collect(tree);
    const visit = node => {
      const target = node.type === 'link' ? node.url
        : node.type === 'linkReference' ? definitions.get(node.identifier) : null;
      if (target != null) {
        node.data = { ...node.data, hProperties: {
          ...node.data?.hProperties, 'data-message-copy-target': target,
        } };
        return; // Do not reinterpret text inside an existing link.
      }
      if (!Array.isArray(node.children)) return;
      node.children = node.children.flatMap(child => {
        if (child.type !== 'text') { visit(child); return [child]; }
        const original = source.slice(child.position?.start?.offset, child.position?.end?.offset);
        // Markdown unescapes a leading UNC slash. Restore only a complete
        // admitted path line, leaving ordinary Markdown escapes untouched.
        const text = original && /^(?:[A-Za-z]:[\\/]|\\\\)/u.test(original.trim())
          && copyableResource(original.trim()) ? original : child.value;
        return resourceTextParts(text).map(part => typeof part === 'string'
          ? { type: 'text', value: part }
          : { type: 'link', url: part.target, children: [{ type: 'text', value: part.target }],
            data: { hProperties: { 'data-message-copy-target': part.target, 'data-message-copy-only': true } } });
      });
    };
    visit(tree);
  };
}
