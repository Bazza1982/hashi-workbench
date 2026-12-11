"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { normalizeBrowserUrl } = require("./embedded_browser_actions");

const BOOKMARKS_SCHEMA_VERSION = 1;
const MAX_TITLE_CHARS = 160;
const MAX_BOOKMARKS = 2000;
const MAX_SEARCH_LIMIT = 200;
const DEFAULT_SEARCH_LIMIT = 50;
const BAR_FOLDER_ID = "folder_bar";
const OTHER_FOLDER_ID = "folder_other";

function createNodeId(prefix = "bm") {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

function normaliseTitle(value, fallback = "") {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE_CHARS);
  return text || fallback;
}

function normaliseBookmarkUrl(value) {
  try {
    return normalizeBrowserUrl(value) || "";
  } catch (_error) {
    return "";
  }
}

function emptyBookmarks() {
  return {
    schema_version: BOOKMARKS_SCHEMA_VERSION,
    bar_visible: false,
    roots: {
      bar: {
        id: BAR_FOLDER_ID,
        type: "folder",
        title: "Bookmarks Bar",
        children: [],
        added_at: new Date().toISOString(),
      },
      other: {
        id: OTHER_FOLDER_ID,
        type: "folder",
        title: "Other Bookmarks",
        children: [],
        added_at: new Date().toISOString(),
      },
    },
  };
}

function clampLimit(value, fallback = DEFAULT_SEARCH_LIMIT) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.trunc(number)));
}

function normaliseNode(raw, depth = 0) {
  if (!raw || typeof raw !== "object" || depth > 12) return null;
  const type = String(raw.type || "").toLowerCase() === "folder" ? "folder" : "url";
  const id = String(raw.id || "").trim();
  if (!/^(bm|folder)_[a-f0-9]{8,32}$/iu.test(id) && ![BAR_FOLDER_ID, OTHER_FOLDER_ID].includes(id)) {
    return null;
  }
  if (type === "folder") {
    const children = Array.isArray(raw.children)
      ? raw.children.map((child) => normaliseNode(child, depth + 1)).filter(Boolean)
      : [];
    return {
      id,
      type: "folder",
      title: normaliseTitle(raw.title, "Folder"),
      children,
      added_at: String(raw.added_at || new Date().toISOString()).slice(0, 40),
    };
  }
  const url = normaliseBookmarkUrl(raw.url);
  if (!url) return null;
  return {
    id,
    type: "url",
    url,
    title: normaliseTitle(raw.title, url),
    added_at: String(raw.added_at || new Date().toISOString()).slice(0, 40),
  };
}

function countNodes(node) {
  if (!node) return 0;
  if (node.type === "url") return 1;
  return (node.children || []).reduce((sum, child) => sum + countNodes(child), 0);
}

function normaliseBookmarks(value) {
  const empty = emptyBookmarks();
  if (!value || typeof value !== "object" || Number(value.schema_version) !== BOOKMARKS_SCHEMA_VERSION) {
    return empty;
  }
  const bar = normaliseNode({
    ...(value.roots && value.roots.bar),
    id: BAR_FOLDER_ID,
    type: "folder",
    title: (value.roots && value.roots.bar && value.roots.bar.title) || "Bookmarks Bar",
  });
  const other = normaliseNode({
    ...(value.roots && value.roots.other),
    id: OTHER_FOLDER_ID,
    type: "folder",
    title: (value.roots && value.roots.other && value.roots.other.title) || "Other Bookmarks",
  });
  return {
    schema_version: BOOKMARKS_SCHEMA_VERSION,
    bar_visible: value.bar_visible !== false,
    roots: {
      bar: bar || empty.roots.bar,
      other: other || empty.roots.other,
    },
  };
}

function readBookmarks(filePath) {
  try {
    return normaliseBookmarks(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch (_error) {
    return emptyBookmarks();
  }
}

function writeBookmarks(filePath, bookmarks) {
  const payload = normaliseBookmarks(bookmarks);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return payload;
}

function walkFolders(node, parentId, visit) {
  if (!node || node.type !== "folder") return;
  visit(node, parentId);
  for (const child of node.children || []) {
    if (child.type === "folder") walkFolders(child, node.id, visit);
  }
}

function rootsOf(bookmarks) {
  return bookmarks && bookmarks.roots && bookmarks.roots.bar && bookmarks.roots.other
    ? bookmarks.roots
    : normaliseBookmarks(bookmarks).roots;
}

function findFolder(bookmarks, folderId) {
  const wanted = String(folderId || "").trim() || BAR_FOLDER_ID;
  const roots = rootsOf(bookmarks);
  if (roots.bar.id === wanted) return { folder: roots.bar, root: "bar" };
  if (roots.other.id === wanted) return { folder: roots.other, root: "other" };
  let found = null;
  walkFolders(roots.bar, null, (folder) => {
    if (folder.id === wanted) found = { folder, root: "bar" };
  });
  if (found) return found;
  walkFolders(roots.other, null, (folder) => {
    if (folder.id === wanted) found = { folder, root: "other" };
  });
  return found;
}

function findNodeById(bookmarks, nodeId) {
  const wanted = String(nodeId || "").trim();
  if (!wanted) return null;
  const roots = rootsOf(bookmarks);

  function search(folder, parentId, rootKey) {
    for (let index = 0; index < folder.children.length; index += 1) {
      const child = folder.children[index];
      if (child.id === wanted) {
        return { node: child, parent: folder, index, root: rootKey, parent_id: parentId };
      }
      if (child.type === "folder") {
        const nested = search(child, child.id, rootKey);
        if (nested) return nested;
      }
    }
    return null;
  }

  if (roots.bar.id === wanted) {
    return { node: roots.bar, parent: null, index: -1, root: "bar", parent_id: "" };
  }
  if (roots.other.id === wanted) {
    return { node: roots.other, parent: null, index: -1, root: "other", parent_id: "" };
  }
  return search(roots.bar, BAR_FOLDER_ID, "bar") || search(roots.other, OTHER_FOLDER_ID, "other");
}

function listBookmarks(bookmarks, { query = "", limit = DEFAULT_SEARCH_LIMIT, parent_id = "" } = {}) {
  const base = normaliseBookmarks(bookmarks);
  const q = String(query || "").trim().toLowerCase();
  const max = clampLimit(limit);
  const parentFilter = String(parent_id || "").trim();
  const items = [];

  function walk(folder, parentId, rootKey) {
    for (const child of folder.children || []) {
      if (child.type === "url") {
        if (parentFilter && parentId !== parentFilter) {
          /* still walk folders below for nested match when no parent filter */
        }
        const matchesParent = !parentFilter || parentId === parentFilter;
        const matchesQuery =
          !q ||
          child.title.toLowerCase().includes(q) ||
          child.url.toLowerCase().includes(q) ||
          (() => {
            try {
              return new URL(child.url).hostname.toLowerCase().includes(q);
            } catch (_error) {
              return false;
            }
          })();
        if (matchesParent && matchesQuery) {
          items.push({
            id: child.id,
            type: "url",
            url: child.url,
            title: child.title,
            parent_id: parentId,
            root: rootKey,
            in_bar: rootKey === "bar",
            added_at: child.added_at,
          });
        }
      } else if (child.type === "folder") {
        if (!parentFilter || parentId === parentFilter) {
          if (!q || child.title.toLowerCase().includes(q)) {
            items.push({
              id: child.id,
              type: "folder",
              title: child.title,
              parent_id: parentId,
              root: rootKey,
              in_bar: rootKey === "bar",
              added_at: child.added_at,
              child_count: (child.children || []).length,
            });
          }
        }
        walk(child, child.id, rootKey);
      }
    }
  }

  walk(base.roots.bar, BAR_FOLDER_ID, "bar");
  walk(base.roots.other, OTHER_FOLDER_ID, "other");
  return {
    items: items.slice(0, max),
    total: items.length,
    bar_visible: base.bar_visible,
    bar: publicBar(base),
    folders: listBookmarkFolders(base),
  };
}

function listBookmarkFolders(bookmarks) {
  const base = normaliseBookmarks(bookmarks);
  const folders = [];

  function walk(folder, parentId, rootKey, depth, pathTitles) {
    const nextPath = [...pathTitles, folder.title];
    folders.push({
      id: folder.id,
      type: "folder",
      title: folder.title,
      parent_id: parentId,
      root: rootKey,
      depth,
      path_titles: nextPath,
      child_count: (folder.children || []).length,
      is_root: [BAR_FOLDER_ID, OTHER_FOLDER_ID].includes(folder.id),
    });
    for (const child of folder.children || []) {
      if (child.type === "folder") {
        walk(child, folder.id, rootKey, depth + 1, nextPath);
      }
    }
  }

  walk(base.roots.bar, "", "bar", 0, []);
  walk(base.roots.other, "", "other", 0, []);
  return folders;
}

function publicBar(bookmarks) {
  const base = normaliseBookmarks(bookmarks);
  return (base.roots.bar.children || []).map((child) => {
    if (child.type === "folder") {
      return {
        id: child.id,
        type: "folder",
        title: child.title,
        child_count: (child.children || []).length,
      };
    }
    return {
      id: child.id,
      type: "url",
      title: child.title,
      url: child.url,
    };
  });
}

function isBookmarkBarVisible(bookmarks) {
  const base = normaliseBookmarks(bookmarks);
  return base.bar_visible === true && (base.roots.bar.children || []).length > 0;
}

function findBookmarkByUrl(bookmarks, url) {
  const href = normaliseBookmarkUrl(url);
  if (!href) return null;
  const listed = listBookmarks(bookmarks, { limit: MAX_SEARCH_LIMIT }).items;
  return listed.find((item) => item.type === "url" && item.url === href) || null;
}

function addBookmark(
  bookmarks,
  { url, title = "", parent_id = OTHER_FOLDER_ID, id = "" } = {}
) {
  const base = normaliseBookmarks(bookmarks);
  const href = normaliseBookmarkUrl(url);
  if (!href) {
    return { bookmarks: base, node: null, error_code: "bookmark_url_invalid" };
  }
  const existing = findBookmarkByUrl(base, href);
  if (existing) {
    return { bookmarks: base, node: existing, error_code: "", existing: true };
  }
  if (countNodes(base.roots.bar) + countNodes(base.roots.other) >= MAX_BOOKMARKS) {
    return { bookmarks: base, node: null, error_code: "bookmark_limit" };
  }
  const folderRef =
    findFolder(base, parent_id || OTHER_FOLDER_ID) ||
    findFolder(base, OTHER_FOLDER_ID);
  const node = {
    id: id && /^(bm|folder)_[a-f0-9]{8,32}$/iu.test(id) ? id : createNodeId("bm"),
    type: "url",
    url: href,
    title: normaliseTitle(title, href),
    added_at: new Date().toISOString(),
  };
  folderRef.folder.children.unshift(node);
  return { bookmarks: normaliseBookmarks(base), node, error_code: "", existing: false };
}

function addFolder(bookmarks, { title = "Folder", parent_id = OTHER_FOLDER_ID } = {}) {
  const base = normaliseBookmarks(bookmarks);
  const folderRef = findFolder(base, parent_id || OTHER_FOLDER_ID) || findFolder(base, OTHER_FOLDER_ID);
  const node = {
    id: createNodeId("folder"),
    type: "folder",
    title: normaliseTitle(title, "Folder"),
    children: [],
    added_at: new Date().toISOString(),
  };
  folderRef.folder.children.unshift(node);
  return { bookmarks: normaliseBookmarks(base), node };
}

function updateBookmark(
  bookmarks,
  nodeId,
  { title, parent_id = "" } = {}
) {
  const base = normaliseBookmarks(bookmarks);
  const found = findNodeById(base, nodeId);
  if (!found || !found.parent) {
    return { bookmarks: base, node: null, moved: false, error_code: "bookmark_missing" };
  }
  if ([BAR_FOLDER_ID, OTHER_FOLDER_ID].includes(found.node.id)) {
    return {
      bookmarks: base,
      node: null,
      moved: false,
      error_code: "bookmark_root_protected",
    };
  }
  const nextTitle = normaliseTitle(title, "");
  if (!nextTitle) {
    return {
      bookmarks: base,
      node: null,
      moved: false,
      error_code: "bookmark_title_required",
    };
  }
  const destinationId = String(parent_id || "").trim();
  let destination = null;
  if (destinationId && destinationId !== found.parent.id) {
    if (found.node.type !== "url") {
      return {
        bookmarks: base,
        node: null,
        moved: false,
        error_code: "bookmark_move_folder_unsupported",
      };
    }
    destination = findFolder(base, destinationId);
    if (!destination) {
      return {
        bookmarks: base,
        node: null,
        moved: false,
        error_code: "bookmark_folder_missing",
      };
    }
  }

  found.node.title = nextTitle;
  let moved = false;
  if (destination) {
    const [node] = found.parent.children.splice(found.index, 1);
    destination.folder.children.unshift(node);
    moved = true;
  }
  const next = normaliseBookmarks(base);
  const updated = findNodeById(next, nodeId);
  return {
    bookmarks: next,
    node: updated ? updated.node : null,
    moved,
    error_code: "",
  };
}

function removeBookmark(bookmarks, nodeId) {
  const base = normaliseBookmarks(bookmarks);
  const found = findNodeById(base, nodeId);
  if (!found || !found.parent) {
    return { bookmarks: base, removed: null, error_code: "bookmark_missing" };
  }
  if ([BAR_FOLDER_ID, OTHER_FOLDER_ID].includes(found.node.id)) {
    return { bookmarks: base, removed: null, error_code: "bookmark_root_protected" };
  }
  const [removed] = found.parent.children.splice(found.index, 1);
  return { bookmarks: normaliseBookmarks(base), removed, error_code: "" };
}

function moveBookmark(bookmarks, nodeId, destinationFolderId) {
  const base = normaliseBookmarks(bookmarks);
  const found = findNodeById(base, nodeId);
  if (!found || !found.parent) {
    return { bookmarks: base, node: null, moved: false, error_code: "bookmark_missing" };
  }
  if (found.node.type !== "url") {
    return {
      bookmarks: base,
      node: null,
      moved: false,
      error_code: "bookmark_pin_url_only",
    };
  }
  const destination = findFolder(base, destinationFolderId);
  if (!destination) {
    return {
      bookmarks: base,
      node: null,
      moved: false,
      error_code: "bookmark_folder_missing",
    };
  }
  if (found.parent.id === destination.folder.id) {
    return {
      bookmarks: base,
      node: found.node,
      moved: false,
      error_code: "",
    };
  }
  const [node] = found.parent.children.splice(found.index, 1);
  destination.folder.children.unshift(node);
  return {
    bookmarks: normaliseBookmarks(base),
    node,
    moved: true,
    error_code: "",
  };
}

function setBarVisible(bookmarks, visible) {
  const base = normaliseBookmarks(bookmarks);
  base.bar_visible = visible === true;
  return base;
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

function exportBookmarksHtml(bookmarks) {
  const base = normaliseBookmarks(bookmarks);

  function renderFolder(folder, indent = 1) {
    const pad = "    ".repeat(indent);
    const lines = [];
    lines.push(`${pad}<DT><H3>${escapeHtml(folder.title)}</H3>`);
    lines.push(`${pad}<DL><p>`);
    for (const child of folder.children || []) {
      if (child.type === "folder") {
        lines.push(...renderFolder(child, indent + 1));
      } else {
        lines.push(
          `${pad}    <DT><A HREF="${escapeHtml(child.url)}">${escapeHtml(child.title)}</A>`
        );
      }
    }
    lines.push(`${pad}</DL><p>`);
    return lines;
  }

  return [
    "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    "<!-- This is an automatically generated file.",
    "     It will be read and overwritten.",
    "     DO NOT EDIT! -->",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    "<TITLE>Bookmarks</TITLE>",
    "<H1>Bookmarks</H1>",
    "<DL><p>",
    ...renderFolder(base.roots.bar, 1),
    ...renderFolder(base.roots.other, 1),
    "</DL><p>",
    "",
  ].join("\n");
}

function importBookmarksHtml(bookmarks, html, { parent_id = OTHER_FOLDER_ID } = {}) {
  const base = normaliseBookmarks(bookmarks);
  const source = String(html || "");
  if (!source.trim()) {
    return { bookmarks: base, imported: 0, error_code: "bookmark_import_empty" };
  }

  // Minimal Netscape HTML parser for <A HREF> links; optional folder via nearest preceding H3.
  const folderStack = [parent_id || OTHER_FOLDER_ID];
  let imported = 0;
  let working = base;
  const tokenRegex =
    /<H3[^>]*>([\s\S]*?)<\/H3>|<A\s+[^>]*HREF\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/A>|<\/DL>/giu;
  let match = tokenRegex.exec(source);
  while (match) {
    if (match[0].toUpperCase().startsWith("</DL")) {
      if (folderStack.length > 1) folderStack.pop();
    } else if (match[1] != null) {
      const title = normaliseTitle(match[1].replace(/<[^>]+>/gu, ""), "Folder");
      const created = addFolder(working, {
        title,
        parent_id: folderStack[folderStack.length - 1],
      });
      working = created.bookmarks;
      if (created.node) folderStack.push(created.node.id);
    } else if (match[2] != null) {
      const result = addBookmark(working, {
        url: match[2],
        title: normaliseTitle(match[3].replace(/<[^>]+>/gu, ""), match[2]),
        parent_id: folderStack[folderStack.length - 1],
      });
      working = result.bookmarks;
      if (result.node && !result.existing && !result.error_code) imported += 1;
    }
    match = tokenRegex.exec(source);
  }
  return { bookmarks: normaliseBookmarks(working), imported, error_code: "" };
}

function omniboxSuggestions(bookmarks, historyEntries, query, limit = 8) {
  const q = String(query || "").trim().toLowerCase();
  const max = clampLimit(limit, 8);
  if (!q || q.length < 1) return [];
  const seen = new Set();
  const out = [];

  function push(item) {
    if (!item || !item.url || seen.has(item.url) || out.length >= max) return;
    seen.add(item.url);
    out.push(item);
  }

  const bookmarkHits = listBookmarks(bookmarks, { query: q, limit: max }).items.filter(
    (item) => item.type === "url"
  );
  for (const hit of bookmarkHits) {
    push({
      source: "bookmark",
      url: hit.url,
      title: hit.title,
      id: hit.id,
    });
  }

  const history = Array.isArray(historyEntries) ? historyEntries : [];
  for (const entry of history) {
    if (!entry || !entry.url) continue;
    const title = String(entry.title || "");
    const url = String(entry.url || "");
    if (
      url.toLowerCase().includes(q) ||
      title.toLowerCase().includes(q) ||
      (() => {
        try {
          return new URL(url).hostname.toLowerCase().includes(q);
        } catch (_error) {
          return false;
        }
      })()
    ) {
      push({
        source: "history",
        url,
        title: title || url,
        id: entry.id || "",
      });
    }
  }
  return out;
}

module.exports = {
  BAR_FOLDER_ID,
  BOOKMARKS_SCHEMA_VERSION,
  DEFAULT_SEARCH_LIMIT,
  MAX_BOOKMARKS,
  MAX_SEARCH_LIMIT,
  OTHER_FOLDER_ID,
  addBookmark,
  addFolder,
  createNodeId,
  emptyBookmarks,
  exportBookmarksHtml,
  findBookmarkByUrl,
  findFolder,
  findNodeById,
  importBookmarksHtml,
  isBookmarkBarVisible,
  listBookmarkFolders,
  listBookmarks,
  moveBookmark,
  normaliseBookmarks,
  normaliseBookmarkUrl,
  omniboxSuggestions,
  publicBar,
  readBookmarks,
  removeBookmark,
  setBarVisible,
  updateBookmark,
  writeBookmarks,
};
