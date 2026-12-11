"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const MAX_ATTACHMENTS = 16;
const ATTACHMENT_TTL_MS = 4 * 60 * 60 * 1000;
// The draft scope token is signed into the selection proof, so it is carried
// in full. Shortening it would make a legitimate session scope stop matching
// the draft it was selected for. The ceiling matches the shared contract.
const MAX_USAGE_SCOPE_CHARACTERS = 8192;
const MAX_THUMBNAIL_SOURCE_BYTES = 32 * 1024 * 1024;
const MAX_THUMBNAIL_DATA_URL_CHARS = 256 * 1024;

const MIME_BY_EXTENSION = Object.freeze({
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".csv": "text/csv",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".md": "text/markdown",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".rtf": "application/rtf",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".wav": "audio/wav",
  ".webp": "image/webp",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xml": "application/xml",
  ".zip": "application/zip",
});

class ChatAttachmentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ChatAttachmentError";
    this.code = String(code || "attachment_invalid");
  }
}

function mediaTypeFor(filePath, isDir = false) {
  if (isDir) return "inode/directory";
  return MIME_BY_EXTENSION[path.extname(String(filePath || "")).toLowerCase()]
    || "application/octet-stream";
}

function kindFor(mediaType, isDir = false) {
  if (isDir) return "folder";
  const value = String(mediaType || "").toLowerCase();
  if (value.startsWith("image/")) return "image";
  if (value.startsWith("audio/")) return "audio";
  if (value.startsWith("video/")) return "video";
  if (value.startsWith("text/") || value.includes("pdf") || value.includes("document")
      || value.includes("sheet") || value.includes("presentation") || value.includes("json")
      || value.includes("xml") || value.includes("rtf")) return "document";
  if (value.includes("zip") || value.includes("archive")) return "archive";
  return "file";
}

function createThumbnail(nativeImage, filePath, size) {
  if (!nativeImage || size > MAX_THUMBNAIL_SOURCE_BYTES) return "";
  try {
    const source = nativeImage.createFromPath(filePath);
    if (!source || source.isEmpty()) return "";
    const dimensions = source.getSize();
    const width = Math.max(1, Number(dimensions.width || 1));
    const height = Math.max(1, Number(dimensions.height || 1));
    const scale = Math.min(72 / width, 72 / height, 1);
    const thumbnail = source.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      quality: "good",
    });
    const dataUrl = thumbnail.toDataURL();
    return dataUrl.length <= MAX_THUMBNAIL_DATA_URL_CHARS ? dataUrl : "";
  } catch (_error) {
    return "";
  }
}

function grantLocalServiceReadAccess(targetPath, isDir, options = {}) {
  // Existing chat callers may ignore the promise. Resolve a result instead of
  // rejecting; File Share explicitly checks it before registering any path.
  if ((options.platform || process.platform) !== "win32") return Promise.resolve({ok:true,applied:false});
  // SID works on non-English Windows. This grant persists until explicitly changed.
  // Removing a File Share reference does not undo the permission.
  const acl = isDir ? "*S-1-5-19:(OI)(CI)RX" : "*S-1-5-19:(R)";
  return new Promise(resolve => {
    try {
      (options.execFile || execFile)("icacls.exe",
        [String(targetPath), "/grant", acl, "/C", "/Q"],
        {windowsHide:true, timeout:8000},
        error => resolve(error ? {ok:false,error_code:"fileshare_permission_failed"} : {ok:true,applied:true,persistent:true}));
    } catch {
      resolve({ok:false,error_code:"fileshare_permission_failed"});
    }
  });
}

function createChatAttachmentRegistry(options = {}) {
  const proofIssuer = typeof options.issueProof === "function" ? options.issueProof : null;
  const nativeImage = options.nativeImage || null;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const records = new Map();

  function sweep() {
    const cutoff = now();
    for (const [id, record] of records.entries()) {
      if (record.expires_at <= cutoff) records.delete(id);
    }
  }

  function inspectPath(rawPath) {
    const chosen = path.resolve(String(rawPath || ""));
    if (!chosen || chosen.length > 4096) {
      throw new ChatAttachmentError("attachment_path_invalid", "Selected path is invalid.");
    }
    let chosenStat;
    let canonical;
    try {
      chosenStat = fs.lstatSync(chosen, { bigint: false });
      if (chosenStat.isSymbolicLink()) {
        throw new ChatAttachmentError(
          "attachment_symlink_not_allowed",
          "Symbolic-link attachments are not supported."
        );
      }
      canonical = fs.realpathSync.native ? fs.realpathSync.native(chosen) : fs.realpathSync(chosen);
      chosenStat = fs.statSync(canonical, { bigint: false });
    } catch (error) {
      if (error instanceof ChatAttachmentError) throw error;
      throw new ChatAttachmentError("attachment_unavailable", "Selected path is unavailable.");
    }
    const isDir = chosenStat.isDirectory();
    const isFile = chosenStat.isFile();
    if (!isDir && !isFile) {
      throw new ChatAttachmentError(
        "attachment_unsupported_type",
        "Only files or folders can be attached as path directions."
      );
    }
    const size = isDir ? 0 : Number(chosenStat.size || 0);
    if (!isDir && (!Number.isSafeInteger(size) || size < 0)) {
      throw new ChatAttachmentError(
        "attachment_unavailable",
        "Selected file size is invalid."
      );
    }
    const mediaType = mediaTypeFor(canonical, isDir);
    grantLocalServiceReadAccess(canonical, isDir);
    return {
      path: canonical,
      name: path.basename(canonical).slice(0, 512) || canonical.slice(0, 512),
      size,
      media_type: mediaType,
      kind: kindFor(mediaType, isDir),
      is_dir: isDir,
      is_file: isFile,
      modified_at_ms: Math.round(Number(chosenStat.mtimeMs || 0)),
      target_identity: objectIdentity(canonical),
    };
  }

  // The object identity bound at selection time. The server re-verifies it on
  // the opened handle before reading a single byte of a fixed copy.
  function objectIdentity(canonical) {
    try {
      const stat = fs.statSync(canonical, { bigint: true });
      if (typeof stat.dev !== "bigint" || typeof stat.ino !== "bigint" || stat.ino <= 0n) return undefined;
      // Mirror of localPathIdentity() in server/chat_path_attachments.js. The
      // size and the change/modification times are part of the identity
      // because a re-created file recycles the freed inode number.
      if (typeof stat.size !== "bigint" || typeof stat.mtimeNs !== "bigint" || typeof stat.ctimeNs !== "bigint") {
        return undefined;
      }
      return {
        device: stat.dev.toString(),
        inode: stat.ino.toString(),
        size: stat.size.toString(),
        mtime_ns: stat.mtimeNs.toString(),
        ctime_ns: stat.ctimeNs.toString(),
      };
    } catch (_error) {
      return undefined;
    }
  }

  // Normalize a registry record into the canonical proof payload shape. The
  // server recomputes exactly these fields when verifying.
  function proofRecordFor(record) {
    return {
      attachment_id: record.attachment_id,
      owner_id: record.owner_id,
      resolved_path: record.path,
      target_identity: record.target_identity,
      is_dir: Boolean(record.is_dir),
      reference_mode: record.reference_mode,
      issued_at_ms: record.issued_at_ms,
      usage_scope: record.usage_scope,
    };
  }

  function publicRecord(record) {
    return {
      attachment_id: record.attachment_id,
      name: record.name,
      local_path: record.path,
      resolved_path: record.path,
      size: record.size,
      media_type: record.media_type,
      kind: record.kind,
      is_dir: Boolean(record.is_dir),
      is_file: Boolean(record.is_file),
      modified_at_ms: record.modified_at_ms,
      reference_mode: record.reference_mode,
      changed_since_selection: false,
      owner_id: record.owner_id,
      issued_at_ms: record.issued_at_ms,
      usage_scope: record.usage_scope,
      target_identity: record.target_identity,
      selection_proof: proofIssuer ? proofIssuer(proofRecordFor(record)) : undefined,
      thumbnail_data_url: record.thumbnail_data_url,
      path_grant: true,
    };
  }

  function register(filePaths, ownerId, selectionOptions = {}) {
    sweep();
    const paths = Array.isArray(filePaths) ? filePaths : [];
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0) {
      throw new ChatAttachmentError("attachment_owner_invalid", "Attachment owner is invalid.");
    }
    if (!paths.length) return [];
    if (paths.length > MAX_ATTACHMENTS) {
      throw new ChatAttachmentError(
        "attachment_count_exceeded",
        `Select no more than ${MAX_ATTACHMENTS} paths at once.`
      );
    }
    const inspected = paths.map(inspectPath);
    const expiresAt = now() + ATTACHMENT_TTL_MS;
    const usageScope = selectionOptions?.usageScope === undefined || selectionOptions?.usageScope === null
      ? ""
      : selectionOptions.usageScope;
    if (typeof usageScope !== "string" || usageScope.length > MAX_USAGE_SCOPE_CHARACTERS) {
      throw new ChatAttachmentError("attachment_scope_invalid", "The draft scope for this selection is invalid.");
    }
    return inspected.map((item) => {
      const attachmentId = crypto.randomUUID();
      const record = {
        ...item,
        attachment_id: attachmentId,
        owner_id: ownerId,
        reference_mode: selectionOptions?.referenceMode === "snapshot" ? "snapshot" : "live",
        issued_at_ms: now(),
        usage_scope: usageScope,
        expires_at: expiresAt,
        thumbnail_data_url: item.kind === "image"
          ? createThumbnail(nativeImage, item.path, item.size)
          : "",
      };
      records.set(attachmentId, record);
      return publicRecord(record);
    });
  }

  function resolve(attachmentIds, ownerId) {
    sweep();
    const ids = Array.isArray(attachmentIds)
      ? [...new Set(attachmentIds.map((value) => String(value || "")).filter(Boolean))]
      : [];
    if (ids.length > MAX_ATTACHMENTS) {
      throw new ChatAttachmentError("attachment_count_exceeded", "Too many attachments.");
    }
    const manifest = ids.map((id) => {
      const record = records.get(id);
      if (!record || record.owner_id !== ownerId) {
        throw new ChatAttachmentError(
          "attachment_grant_invalid",
          "The local attachment selection has expired."
        );
      }
      const current = inspectPath(record.path);
      if (Boolean(current.is_dir) !== Boolean(record.is_dir)) {
        throw new ChatAttachmentError(
          "attachment_changed",
          "A selected path changed type after it was attached."
        );
      }
      if (
        current.modified_at_ms !== record.modified_at_ms
        || (!current.is_dir && current.size !== record.size)
      ) {
        throw new ChatAttachmentError(
          "attachment_changed",
          "A selected path changed after it was attached."
        );
      }
      return {
        attachment_id: id,
        path: current.path,
        name: current.name,
        size: current.size,
        media_type: current.media_type,
        kind: current.kind,
        is_dir: current.is_dir,
        is_file: current.is_file,
        modified_at_ms: current.modified_at_ms,
        reference_mode: record.reference_mode,
        changed_since_selection: false,
        owner_id: record.owner_id,
        issued_at_ms: record.issued_at_ms,
        usage_scope: record.usage_scope,
        target_identity: record.target_identity,
        selection_proof: proofIssuer ? proofIssuer(proofRecordFor(record)) : undefined,
        path_grant: true,
      };
    });
    return manifest;
  }

  // Which of the requested selections this owner still holds. Release has to
  // write the revocation durably before it drops the local grant, so it needs
  // the IDs without mutating the registry yet.
  function ownedIds(attachmentIds, ownerId) {
    const owned = [];
    for (const rawId of Array.isArray(attachmentIds) ? attachmentIds : []) {
      const id = String(rawId || "");
      const record = records.get(id);
      if (record && record.owner_id === ownerId && !owned.includes(id)) owned.push(id);
    }
    return owned;
  }

  function ownerIds(ownerId) {
    const owned = [];
    for (const [id, record] of records.entries()) {
      if (record.owner_id === ownerId) owned.push(id);
    }
    return owned;
  }

  function release(attachmentIds, ownerId) {
    const released = [];
    for (const rawId of Array.isArray(attachmentIds) ? attachmentIds : []) {
      const id = String(rawId || "");
      const record = records.get(id);
      if (record && record.owner_id === ownerId) {
        records.delete(id);
        released.push(id);
      }
    }
    return released;
  }

  function clearOwner(ownerId) {
    const released = [];
    for (const [id, record] of records.entries()) {
      if (record.owner_id === ownerId) {
        records.delete(id);
        released.push(id);
      }
    }
    return released;
  }

  return {
    register,
    resolve,
    ownedIds,
    ownerIds,
    release,
    clearOwner,
    limits: Object.freeze({
      max_attachments: MAX_ATTACHMENTS,
      supports_folders: true,
      path_directions_only: true,
    }),
  };
}

module.exports = {
  ChatAttachmentError,
  createChatAttachmentRegistry,
  kindFor,
  mediaTypeFor,
  grantLocalServiceReadAccess,
};
