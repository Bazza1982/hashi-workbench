// HASHI Shared Token control routes.
//
// GET    /api/hashi/shared-token  -> masked state only
// POST   /api/hashi/shared-token  -> validate, save privately, then prove it
// DELETE /api/hashi/shared-token  -> clear the private value (revert to inherited)
//
// The value is never returned over HTTP and never logged. Every save is
// followed by a real probe of each enabled connection so the operator learns
// whether the credential actually authenticates, fails authentication, or
// cannot reach the instance at all - three very different problems.
import express from 'express';

import {
  SharedTokenStoreError,
  normalizeSharedToken,
  sharedTokenFormatWarning,
  sharedTokenIssue,
} from './hashi_shared_token.js';

const ERROR_STATUS = {
  shared_token_invalid: 400,
  shared_token_env_locked: 409,
  shared_token_acl_failed: 500,
  shared_token_store_invalid: 500,
  shared_token_store_unreadable: 500,
};

function connectionOutcome(probe) {
  if (probe?.authenticated && probe?.online) return 'authenticated';
  if (probe?.failure_layer === 'credential') return 'credential_missing';
  if (probe?.failure_layer === 'remote_authentication') return 'authentication_failed';
  if (probe && probe.reachable === false) return 'transport_failed';
  return 'failed';
}

export function createHashiSharedTokenRouter({ registry, gateway } = {}) {
  const router = express.Router();

  const state = () => registry.sharedTokenState();

  const verify = async () => {
    const current = state();
    const connections = (registry.load().connections || []).filter((connection) => connection.enabled);
    // No effective credential means no request is even attempted: the gateway
    // refuses before it dials. Claiming "unreachable" here would blame the
    // network for a local configuration gap.
    if (!current.configured) {
      const entries = connections.map((connection) => ({
        id: connection.id,
        name: connection.display_name || connection.name || connection.id,
        outcome: 'credential_missing',
        status: 0,
        reachable: false,
        requested: false,
      }));
      return {
        checked_at: new Date().toISOString(),
        credential: { configured: false, source: current.source },
        summary: {
          total: entries.length,
          authenticated: 0,
          authentication_failed: 0,
          transport_failed: 0,
          credential_missing: entries.length,
          failed: 0,
        },
        connections: entries,
      };
    }
    const probes = await Promise.all(connections.map(async (connection) => {
      const probe = await gateway.probe(connection.id);
      return {
        id: connection.id,
        name: connection.display_name || connection.name || connection.id,
        outcome: connectionOutcome(probe),
        status: Number(probe?.status || 0),
        reachable: probe?.reachable !== false,
        requested: probe?.requested !== false,
      };
    }));
    const count = (outcome) => probes.filter((probe) => probe.outcome === outcome).length;
    return {
      checked_at: new Date().toISOString(),
      credential: { configured: true, source: current.source },
      summary: {
        total: probes.length,
        authenticated: count('authenticated'),
        authentication_failed: count('authentication_failed'),
        transport_failed: count('transport_failed'),
        credential_missing: count('credential_missing'),
        failed: count('failed'),
      },
      connections: probes,
    };
  };

  const failure = (res, error) => {
    const code = error instanceof SharedTokenStoreError ? error.code : 'shared_token_save_failed';
    return res.status(ERROR_STATUS[code] || 500).json({
      ok: false,
      error_code: code,
      error: error?.message || 'The Shared Token could not be saved.',
      token: state(),
    });
  };

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    next();
  });

  router.get('/', (_req, res) => {
    res.json({ ok: true, token: state() });
  });

  router.post('/', express.json({ limit: '8kb' }), async (req, res) => {
    const raw = req.body?.token;
    const token = normalizeSharedToken(raw);
    const issue = sharedTokenIssue(token);
    if (issue) {
      return res.status(400).json({
        ok: false,
        error_code: 'shared_token_invalid',
        error: 'The Shared Token is not valid.',
        detail: issue,
        token: state(),
      });
    }
    const before = state();
    if (before.env_locked) {
      return res.status(409).json({
        ok: false,
        error_code: 'shared_token_env_locked',
        error: 'HASHI_REMOTE_SHARED_TOKEN is set for this Workbench process and takes precedence; save is disabled until it is removed.',
        token: before,
      });
    }
    try {
      // The caller's write id is echoed back on every later read, so a panel can
      // prove that THIS submission landed instead of guessing from the tail.
      await registry.sharedTokenStore.save(token, { writeId: req.get('x-write-id') });
    } catch (error) {
      return failure(res, error);
    }
    const after = state();
    const verification = await verify();
    return res.json({
      ok: true,
      token: after,
      verification,
      format_warning: sharedTokenFormatWarning(token),
      trimmed: raw !== token,
    });
  });

  router.delete('/', async (req, res) => {
    const before = state();
    if (before.env_locked) {
      return res.status(409).json({
        ok: false,
        error_code: 'shared_token_env_locked',
        error: 'HASHI_REMOTE_SHARED_TOKEN is set for this Workbench process and takes precedence; clearing is disabled until it is removed.',
        token: before,
      });
    }
    try {
      await registry.sharedTokenStore.clear({ writeId: req.get('x-write-id') });
    } catch (error) {
      return failure(res, error);
    }
    const after = state();
    const verification = await verify();
    return res.json({
      ok: true,
      token: after,
      verification,
      // Clearing the private copy does not necessarily leave Workbench without
      // a credential: HASHI secrets or the environment may still supply one.
      inherited: after.source === 'inherited' || after.source === 'environment',
      credential_source: after.source,
    });
  });

  return router;
}
