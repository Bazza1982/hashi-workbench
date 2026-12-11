import crypto from 'node:crypto';

import {
  encodePortableCanvas,
  isPortableCanvas,
  PORTABLE_FORMAT,
  preparePortableImport,
  serializePortableCanvas,
} from './canvas_portable.js';
import { CanvasDeviceKeyStore } from './canvas_device_key.js';
import { CanvasEnterpriseKeyStore } from './canvas_enterprise_key.js';
import { CanvasStoreError } from './canvas_store.js';
import {
  BLUEBOX_PORTABLE_FORMAT,
  decodePortableBluebox,
  isPortableBluebox,
  serializePortableBluebox,
} from './canvas/bluebox_portable.js';
import { matchesNamespacedContract } from '../shared/namespaced_contract.js';

export const PROTECTED_MAGIC = 'HASHICANVAS';
export const PROTECTED_FORMAT = 'hashi-canvas-protected';
export const PROTECTED_FORMAT_VERSION = 1;
export const PROTECTED_EXTENSION = '.hashicanvas';
export const PROTECTED_MIME = 'application/vnd.hashi.canvas-protected+json';
export const BLUEBOX_PROTECTED_MAGIC = 'HASHIBLUEBOX';
export const BLUEBOX_PROTECTED_FORMAT = 'hashi-bluebox-protected';
export const BLUEBOX_PROTECTED_FORMAT_VERSION = 1;
export const BLUEBOX_PROTECTED_EXTENSION = '.hashibluebox';
export const BLUEBOX_PROTECTED_MIME = 'application/vnd.hashi.bluebox-protected+json';
export const PROTECTED_AEAD = 'AES-256-GCM';
export const PROTECTED_DEK_BITS = 256;
export const RECOVERY_KDF = 'PBKDF2-HMAC-SHA256';
export const RECOVERY_PBKDF2_ITERATIONS = 310_000;

const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
const DEK_BYTES = PROTECTED_DEK_BITS / 8;

function b64(buffer) {
  return Buffer.from(buffer).toString('base64');
}

function fromB64(value, field) {
  try {
    const buffer = Buffer.from(String(value || ''), 'base64');
    if (!buffer.length) {
      throw new Error('empty');
    }
    return buffer;
  } catch {
    throw new CanvasStoreError(
      'canvas_protected_invalid',
      `Protected Canvas field ${field} is invalid.`,
      400,
      { field },
    );
  }
}

function canonicalAad(aad) {
  const canonical = {
    format: aad.format,
    format_version: aad.format_version,
  };
  if (aad.bluebox_export_id !== undefined) {
    canonical.bluebox_export_id = aad.bluebox_export_id;
  } else {
    canonical.canvas_export_id = aad.canvas_export_id;
  }
  return Buffer.from(JSON.stringify(canonical), 'utf8');
}

function aesGcmEncrypt(key, plaintext, aadBuffer) {
  const nonce = crypto.randomBytes(GCM_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aadBuffer);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { nonce, ciphertext, tag };
}

function aesGcmDecrypt(key, { nonce, ciphertext, tag }, aadBuffer) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(aadBuffer);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new CanvasStoreError(
      'canvas_protected_decrypt_failed',
      'Protected Canvas could not be decrypted.',
      400,
    );
  }
}

function wrapDek(kek, dek, aadBuffer) {
  const { nonce, ciphertext, tag } = aesGcmEncrypt(kek, dek, aadBuffer);
  // ciphertext is the wrapped DEK bytes (same length as DEK for GCM).
  return {
    nonce_b64: b64(nonce),
    wrapped_dek_b64: b64(ciphertext),
    tag_b64: b64(tag),
  };
}

function unwrapDek(kek, wrap, aadBuffer) {
  return aesGcmDecrypt(kek, {
    nonce: fromB64(wrap.nonce_b64, 'wrap.nonce_b64'),
    ciphertext: fromB64(wrap.wrapped_dek_b64, 'wrap.wrapped_dek_b64'),
    tag: fromB64(wrap.tag_b64, 'wrap.tag_b64'),
  }, aadBuffer);
}

function deriveRecoveryKek(passphrase, salt, iterations = RECOVERY_PBKDF2_ITERATIONS) {
  const secret = String(passphrase || '');
  if (secret.length < 16) {
    throw new CanvasStoreError(
      'canvas_recovery_key_weak',
      'Recovery key must be at least 16 characters.',
      400,
    );
  }
  return crypto.pbkdf2Sync(
    secret,
    salt,
    iterations,
    DEK_BYTES,
    'sha256',
  );
}

export function generateRecoveryKey() {
  // High-entropy customer recovery material (shown once at export; never logged).
  return crypto.randomBytes(32).toString('base64url');
}

export function protectedFilename(title, id = 'canvas') {
  const base = String(title || id || 'canvas')
    .normalize('NFKD')
    .replace(/[^\w\u4e00-\u9fff\-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'canvas';
  return `${base}${PROTECTED_EXTENSION}`;
}

export function isProtectedContainer(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return matchesNamespacedContract(value.format, PROTECTED_FORMAT)
    || value.magic === PROTECTED_MAGIC;
}

export function isProtectedBlueboxContainer(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return matchesNamespacedContract(value.format, BLUEBOX_PROTECTED_FORMAT)
    || value.magic === BLUEBOX_PROTECTED_MAGIC;
}

export function serializeProtectedCanvas(container, { pretty = true } = {}) {
  return pretty ? `${JSON.stringify(container, null, 2)}\n` : JSON.stringify(container);
}

export function protectedBlueboxFilename(name, id = 'bluebox') {
  const base = String(name || id || 'bluebox')
    .normalize('NFKD')
    .replace(/[^\w\u4e00-\u9fff\-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'bluebox';
  return `${base}${BLUEBOX_PROTECTED_EXTENSION}`;
}

function buildWrapSet(dek, aadBuffer, {
  includeDeviceWrap = true,
  includeEnterpriseWrap = false,
  includeRecoveryWrap = true,
  recoveryKey,
  deviceKeyStore = new CanvasDeviceKeyStore(),
  enterpriseKeyStore = new CanvasEnterpriseKeyStore(),
} = {}) {
  const wraps = [];
  if (includeDeviceWrap) {
    const device = deviceKeyStore.loadOrCreate();
    wraps.push({
      kind: 'device',
      device_id: device.device_id,
      ...wrapDek(device.kek, dek, aadBuffer),
    });
  }
  if (includeEnterpriseWrap) {
    const enterprise = enterpriseKeyStore.load();
    wraps.push({
      kind: 'enterprise',
      org_id: enterprise.org_id,
      ...wrapDek(enterprise.kek, dek, aadBuffer),
    });
  }
  if (includeRecoveryWrap) {
    if (!recoveryKey) {
      throw new CanvasStoreError(
        'canvas_recovery_key_required',
        'A customer recovery key is required for protected export.',
        400,
      );
    }
    const salt = crypto.randomBytes(16);
    const recoveryKek = deriveRecoveryKek(recoveryKey, salt);
    wraps.push({
      kind: 'recovery',
      kdf: RECOVERY_KDF,
      iterations: RECOVERY_PBKDF2_ITERATIONS,
      salt_b64: b64(salt),
      ...wrapDek(recoveryKek, dek, aadBuffer),
    });
  }
  if (!wraps.length) {
    throw new CanvasStoreError(
      'canvas_protected_invalid',
      'At least one key wrap is required.',
      400,
    );
  }
  return wraps;
}

/**
 * Encrypt an L1 portable document into an L2 .hashicanvas JSON envelope.
 * Always includes a recovery wrap by default. Device/enterprise wraps optional.
 */
export function encryptPortableCanvas(portableOrDocument, {
  recoveryKey,
  recoveryHint = '',
  includeDeviceWrap = true,
  includeEnterpriseWrap = false,
  deviceKeyStore = new CanvasDeviceKeyStore(),
  enterpriseKeyStore = new CanvasEnterpriseKeyStore(),
  canvasExportId = crypto.randomUUID(),
  localeHint,
} = {}) {
  if (!recoveryKey) {
    throw new CanvasStoreError(
      'canvas_recovery_key_required',
      'A customer recovery key is required for protected export.',
      400,
    );
  }

  const portable = isPortableCanvas(portableOrDocument)
    ? portableOrDocument
    : encodePortableCanvas(portableOrDocument, { localeHint });

  const plaintext = Buffer.from(serializePortableCanvas(portable, { pretty: false }), 'utf8');
  const dek = crypto.randomBytes(DEK_BYTES);
  const aad = {
    format: PROTECTED_FORMAT,
    format_version: PROTECTED_FORMAT_VERSION,
    canvas_export_id: String(canvasExportId),
  };
  const aadBuffer = canonicalAad(aad);
  const content = aesGcmEncrypt(dek, plaintext, aadBuffer);

  let wraps;
  try {
    wraps = buildWrapSet(dek, aadBuffer, {
      includeDeviceWrap,
      includeEnterpriseWrap,
      includeRecoveryWrap: true,
      recoveryKey,
      deviceKeyStore,
      enterpriseKeyStore,
    });
  } finally {
    dek.fill(0);
  }

  return {
    magic: PROTECTED_MAGIC,
    format: PROTECTED_FORMAT,
    format_version: PROTECTED_FORMAT_VERSION,
    canvas_export_id: aad.canvas_export_id,
    crypto: {
      aead: PROTECTED_AEAD,
      dek_bits: PROTECTED_DEK_BITS,
      content_nonce_b64: b64(content.nonce),
      wraps,
    },
    aad,
    ciphertext_b64: b64(content.ciphertext),
    tag_b64: b64(content.tag),
    signature: null,
    recovery_hint: {
      has_recovery_wrap: true,
      hint: String(recoveryHint || '').slice(0, 120),
    },
  };
}

/** Encrypt a validated portable Bluebox into an .hashibluebox envelope. */
export function encryptPortableBluebox(portable, {
  recoveryKey,
  recoveryHint = '',
  includeDeviceWrap = true,
  includeEnterpriseWrap = false,
  deviceKeyStore = new CanvasDeviceKeyStore(),
  enterpriseKeyStore = new CanvasEnterpriseKeyStore(),
  blueboxExportId = crypto.randomUUID(),
} = {}) {
  if (!recoveryKey) {
    throw new CanvasStoreError(
      'canvas_recovery_key_required',
      'A customer recovery key is required for protected Bluebox export.',
      400,
    );
  }
  const decoded = decodePortableBluebox(portable);
  const plaintext = Buffer.from(
    serializePortableBluebox(decoded.envelope, { pretty: false }),
    'utf8',
  );
  const dek = crypto.randomBytes(DEK_BYTES);
  const aad = {
    format: BLUEBOX_PROTECTED_FORMAT,
    format_version: BLUEBOX_PROTECTED_FORMAT_VERSION,
    bluebox_export_id: String(blueboxExportId),
  };
  const aadBuffer = canonicalAad(aad);
  const content = aesGcmEncrypt(dek, plaintext, aadBuffer);
  let wraps;
  try {
    wraps = buildWrapSet(dek, aadBuffer, {
      includeDeviceWrap,
      includeEnterpriseWrap,
      includeRecoveryWrap: true,
      recoveryKey,
      deviceKeyStore,
      enterpriseKeyStore,
    });
  } finally {
    dek.fill(0);
  }
  return {
    magic: BLUEBOX_PROTECTED_MAGIC,
    format: BLUEBOX_PROTECTED_FORMAT,
    format_version: BLUEBOX_PROTECTED_FORMAT_VERSION,
    bluebox_export_id: aad.bluebox_export_id,
    payload_format: BLUEBOX_PORTABLE_FORMAT,
    crypto: {
      aead: PROTECTED_AEAD,
      dek_bits: PROTECTED_DEK_BITS,
      content_nonce_b64: b64(content.nonce),
      wraps,
    },
    aad,
    ciphertext_b64: b64(content.ciphertext),
    tag_b64: b64(content.tag),
    signature: null,
    recovery_hint: {
      has_recovery_wrap: true,
      hint: String(recoveryHint || '').slice(0, 120),
    },
  };
}

function resolveDek(container, {
  recoveryKey,
  deviceKeyStore = new CanvasDeviceKeyStore(),
  enterpriseKeyStore = new CanvasEnterpriseKeyStore(),
} = {}, { bluebox = false } = {}) {
  const validContainer = bluebox
    ? isProtectedBlueboxContainer(container)
    : isProtectedContainer(container);
  const expectedFormat = bluebox ? BLUEBOX_PROTECTED_FORMAT : PROTECTED_FORMAT;
  const expectedVersion = bluebox
    ? BLUEBOX_PROTECTED_FORMAT_VERSION
    : PROTECTED_FORMAT_VERSION;
  const exportIdField = bluebox ? 'bluebox_export_id' : 'canvas_export_id';
  if (!validContainer) {
    throw new CanvasStoreError(
      'canvas_protected_invalid',
      bluebox
        ? 'File is not an HASHI protected Bluebox (.hashibluebox).'
        : 'File is not an HASHI protected Canvas (.hashicanvas).',
      400,
    );
  }
  if (Number(container.format_version) !== expectedVersion) {
    throw new CanvasStoreError(
      'canvas_protected_version_unsupported',
      'Protected Canvas format version is unsupported.',
      409,
    );
  }
  if (container.crypto?.aead !== PROTECTED_AEAD) {
    throw new CanvasStoreError(
      'canvas_protected_invalid',
      'Protected Canvas uses an unsupported AEAD.',
      400,
    );
  }

  const aad = container.aad || {
    format: container.format,
    format_version: container.format_version,
    [exportIdField]: container[exportIdField],
  };
  if (
    !matchesNamespacedContract(container.format, expectedFormat)
    || aad.format !== container.format
    || Number(aad.format_version) !== expectedVersion
    || aad[exportIdField] !== container[exportIdField]
  ) {
    throw new CanvasStoreError(
      'canvas_protected_aad_mismatch',
      'Protected Canvas integrity check failed (AAD mismatch).',
      400,
    );
  }
  const aadBuffer = canonicalAad(aad);
  const wraps = Array.isArray(container.crypto?.wraps) ? container.crypto.wraps : [];
  if (!wraps.length) {
    throw new CanvasStoreError(
      'canvas_protected_invalid',
      'Protected Canvas has no key wraps.',
      400,
    );
  }

  const errors = [];
  const hasDeviceWrap = wraps.some((item) => item.kind === 'device');
  const hasEnterpriseWrap = wraps.some((item) => item.kind === 'enterprise');
  const hasRecoveryWrap = wraps.some((item) => item.kind === 'recovery');

  // Unlock order: device → enterprise → recovery.
  const deviceWrap = wraps.find((item) => item.kind === 'device');
  if (deviceWrap) {
    try {
      const device = deviceKeyStore.loadOrCreate();
      if (deviceWrap.device_id && deviceWrap.device_id !== device.device_id) {
        errors.push('device_id_mismatch');
      } else {
        return {
          dek: unwrapDek(device.kek, deviceWrap, aadBuffer),
          unlocked_by: 'device',
          aadBuffer,
        };
      }
    } catch (error) {
      errors.push(error?.code || 'device_unwrap_failed');
    }
  }

  const enterpriseWrap = wraps.find((item) => item.kind === 'enterprise');
  if (enterpriseWrap) {
    try {
      const enterprise = enterpriseKeyStore.load();
      if (enterpriseWrap.org_id && enterpriseWrap.org_id !== enterprise.org_id) {
        errors.push('enterprise_org_mismatch');
      } else {
        return {
          dek: unwrapDek(enterprise.kek, enterpriseWrap, aadBuffer),
          unlocked_by: 'enterprise',
          aadBuffer,
          org_id: enterprise.org_id,
        };
      }
    } catch (error) {
      errors.push(error?.code || 'enterprise_unwrap_failed');
    }
  }

  const recoveryWrap = wraps.find((item) => item.kind === 'recovery');
  if (recoveryWrap) {
    if (!recoveryKey) {
      throw new CanvasStoreError(
        'canvas_recovery_key_required',
        'This protected Canvas requires a recovery key on this machine.',
        401,
        {
          recovery_hint: container.recovery_hint || null,
          has_device_wrap: hasDeviceWrap,
          has_enterprise_wrap: hasEnterpriseWrap,
          has_recovery_wrap: hasRecoveryWrap,
        },
      );
    }
    try {
      const salt = fromB64(recoveryWrap.salt_b64, 'recovery.salt_b64');
      const iterations = Number(recoveryWrap.iterations) || RECOVERY_PBKDF2_ITERATIONS;
      const recoveryKek = deriveRecoveryKek(recoveryKey, salt, iterations);
      return {
        dek: unwrapDek(recoveryKek, recoveryWrap, aadBuffer),
        unlocked_by: 'recovery',
        aadBuffer,
      };
    } catch (error) {
      if (error instanceof CanvasStoreError && error.code === 'canvas_recovery_key_weak') {
        throw error;
      }
      throw new CanvasStoreError(
        'canvas_recovery_key_invalid',
        'Recovery key is incorrect or the protected file is damaged.',
        401,
        { recovery_hint: container.recovery_hint || null },
      );
    }
  }

  throw new CanvasStoreError(
    'canvas_protected_unlock_failed',
    'No usable key wrap is available for this protected Canvas.',
    401,
    { errors, has_device_wrap: hasDeviceWrap, has_enterprise_wrap: hasEnterpriseWrap },
  );
}

/**
 * Decrypt an L2 container to the L1 portable JSON object.
 */
export function decryptProtectedCanvas(container, options = {}) {
  const { dek, unlocked_by, org_id: orgId } = resolveDek(container, options);
  const aadBuffer = canonicalAad(container.aad || {
    format: container.format,
    format_version: container.format_version,
    canvas_export_id: container.canvas_export_id,
  });
  try {
    const plaintext = aesGcmDecrypt(dek, {
      nonce: fromB64(container.crypto.content_nonce_b64, 'content_nonce_b64'),
      ciphertext: fromB64(container.ciphertext_b64, 'ciphertext_b64'),
      tag: fromB64(container.tag_b64, 'tag_b64'),
    }, aadBuffer);
    let portable;
    try {
      portable = JSON.parse(plaintext.toString('utf8'));
    } catch {
      throw new CanvasStoreError(
        'canvas_protected_payload_invalid',
        'Protected Canvas payload is not valid JSON.',
        400,
      );
    }
    if (!isPortableCanvas(portable)) {
      throw new CanvasStoreError(
        'canvas_protected_payload_invalid',
        'Protected Canvas payload is not a portable Canvas document.',
        400,
      );
    }
    return { portable, unlocked_by, org_id: orgId || null };
  } finally {
    dek.fill(0);
  }
}

export function decryptProtectedBluebox(container, options = {}) {
  const { dek, unlocked_by, org_id: orgId } = resolveDek(
    container,
    options,
    { bluebox: true },
  );
  const aadBuffer = canonicalAad(container.aad || {
    format: container.format,
    format_version: container.format_version,
    bluebox_export_id: container.bluebox_export_id,
  });
  try {
    const plaintext = aesGcmDecrypt(dek, {
      nonce: fromB64(container.crypto.content_nonce_b64, 'content_nonce_b64'),
      ciphertext: fromB64(container.ciphertext_b64, 'ciphertext_b64'),
      tag: fromB64(container.tag_b64, 'tag_b64'),
    }, aadBuffer);
    let portable;
    try {
      portable = JSON.parse(plaintext.toString('utf8'));
    } catch {
      throw new CanvasStoreError(
        'bluebox_protected_payload_invalid',
        'Protected Bluebox payload is not valid JSON.',
        400,
      );
    }
    if (!isPortableBluebox(portable)) {
      throw new CanvasStoreError(
        'bluebox_protected_payload_invalid',
        'Protected Bluebox payload is not a portable Bluebox.',
        400,
      );
    }
    const decoded = decodePortableBluebox(portable);
    return {
      portable: decoded.envelope,
      unlocked_by,
      org_id: orgId || null,
    };
  } finally {
    dek.fill(0);
  }
}

/**
 * Admin-approved re-wrap of an existing protected container.
 * Does not change ciphertext; only rebuilds key wraps around the same DEK.
 *
 * Actions:
 * - bind_device: replace device wrap with this machine's device KEK
 * - add_enterprise: ensure enterprise wrap for enrolled org
 * - transfer_package: strip foreign device wraps; keep recovery + enterprise if available
 *   (requires admin_approval token for audit trail)
 */
export function rewrapProtectedCanvas(container, {
  action,
  recoveryKey,
  adminApproval,
  keepRecoveryWrap = true,
  deviceKeyStore = new CanvasDeviceKeyStore(),
  enterpriseKeyStore = new CanvasEnterpriseKeyStore(),
} = {}) {
  const allowed = new Set(['bind_device', 'add_enterprise', 'transfer_package']);
  if (!allowed.has(action)) {
    throw new CanvasStoreError(
      'canvas_rewrap_action_invalid',
      'Unsupported rewrap action.',
      400,
    );
  }
  if (action === 'transfer_package') {
    const token = String(adminApproval || '').trim();
    if (token.length < 8) {
      throw new CanvasStoreError(
        'canvas_transfer_approval_required',
        'Administrator approval is required for secure transfer packages.',
        403,
      );
    }
  }

  const resolved = resolveDek(container, {
    recoveryKey,
    deviceKeyStore,
    enterpriseKeyStore,
  });
  const { dek, unlocked_by, aadBuffer } = resolved;
  const existingWraps = Array.isArray(container.crypto?.wraps) ? container.crypto.wraps : [];
  const existingRecovery = existingWraps.find((item) => item.kind === 'recovery');
  const existingEnterprise = existingWraps.find((item) => item.kind === 'enterprise');
  const enrolled = Boolean(enterpriseKeyStore.status().enrolled);

  try {
    let includeDeviceWrap = false;
    let rebuildEnterprise = false;
    let preserveEnterprise = false;
    if (action === 'bind_device') {
      includeDeviceWrap = true;
      rebuildEnterprise = enrolled && Boolean(existingEnterprise);
      preserveEnterprise = !enrolled && Boolean(existingEnterprise);
    } else if (action === 'add_enterprise') {
      includeDeviceWrap = true;
      rebuildEnterprise = true;
      if (!enrolled) {
        throw new CanvasStoreError(
          'canvas_enterprise_not_enrolled',
          'This machine is not enrolled in an enterprise Canvas key.',
          404,
        );
      }
    } else if (action === 'transfer_package') {
      // Strip device wraps so the package is not bound to the source machine.
      includeDeviceWrap = false;
      rebuildEnterprise = enrolled;
      preserveEnterprise = !enrolled && Boolean(existingEnterprise);
    }

    const wraps = buildWrapSet(dek, aadBuffer, {
      includeDeviceWrap,
      includeEnterpriseWrap: rebuildEnterprise,
      includeRecoveryWrap: keepRecoveryWrap && Boolean(recoveryKey),
      recoveryKey,
      deviceKeyStore,
      enterpriseKeyStore,
    });

    if (keepRecoveryWrap && !recoveryKey && existingRecovery) {
      wraps.push(existingRecovery);
    }
    if (preserveEnterprise && existingEnterprise) {
      wraps.push(existingEnterprise);
    }

    // Deduplicate kinds (prefer rebuilt over preserved).
    const byKind = new Map();
    for (const wrap of wraps) byKind.set(wrap.kind, wrap);
    const finalWraps = [...byKind.values()];

    return {
      protected: {
        ...container,
        crypto: {
          ...container.crypto,
          wraps: finalWraps,
        },
      },
      unlocked_by,
      action,
      wrap_kinds: finalWraps.map((item) => item.kind),
    };
  } finally {
    dek.fill(0);
  }
}

/**
 * detect → decrypt (if needed) → preparePortableImport.
 */
export function prepareAnyPortableImport(input, {
  recoveryKey,
  deviceKeyStore,
  enterpriseKeyStore,
  artefactExists,
  agentExists,
  titleOverride,
} = {}) {
  let value = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch {
      throw new CanvasStoreError(
        'canvas_portable_invalid_json',
        'File is not valid JSON.',
        400,
      );
    }
  }

  if (isProtectedContainer(value)) {
    const { portable, unlocked_by, org_id: orgId } = decryptProtectedCanvas(value, {
      recoveryKey,
      deviceKeyStore,
      enterpriseKeyStore,
    });
    const prepared = preparePortableImport(portable, {
      artefactExists,
      agentExists,
      titleOverride,
    });
    return {
      ...prepared,
      format: 'protected',
      unlocked_by,
      protected: true,
      org_id: orgId || null,
    };
  }

  const prepared = preparePortableImport(value, {
    artefactExists,
    agentExists,
    titleOverride,
  });
  return {
    ...prepared,
    protected: false,
    unlocked_by: null,
    org_id: null,
  };
}
