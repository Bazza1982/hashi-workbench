// Which Minato issues a reader has already put away, and for which occurrence.
//
// "Ignore" has to quiet the noise without blinding the operator: an issue is
// dismissed for the occurrence the reader actually saw — same code, same
// component, same affected agents, same observed moment, on the same HASHI
// connection. A later report of the same code is a new occurrence and shows
// again.
//
// Two things this store must never do:
//   * invent the occurrence at dismissal time. The reader posts the fingerprint
//     it was given; a fingerprint that is no longer live is refused, so a stale
//     page cannot silence the report that replaced it.
//   * answer for another HASHI connection. Two instances can report the same
//     code and component; the connection the issue came from is part of its
//     identity.
//
// HASHI startup issues carry no timestamp, so this store supplies the stamp:
// the moment the issue was first seen while continuously reported. It renews as
// soon as the issue clears and comes back, and it lives in memory, so a restart
// of the workbench makes a dismissed issue visible again — never the other way
// round.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeDurableFile } from './state_file_durability.js';

const DEFAULT_STATE_DIR = fileURLToPath(new URL('../state/workbench', import.meta.url));
const SCHEMA_VERSION = 1;
const MAX_ENTRIES = 200;

// A fingerprint is handed out by the projection, copied by the page, posted back
// on dismissal, checked against the live set and written to the state file. It
// has to be the same string at every one of those layers.
//
// The identity it stands for is unbounded: a startup failure naming sixteen
// nineteen-character Agents produced a 397-character string, which the layers in
// between clipped to 300 and to 200. A clipped fingerprint matches no live
// occurrence, so a real alert became impossible to put away. Hashing keeps the
// string short and fixed-length whatever the report names; nothing is lost,
// because the store also records the code and component beside it.
const INSTANCE_LIMIT = 200;
export const ISSUE_INSTANCE_LENGTH = 46;

function boundedText(value, maximum) {
  return typeof value === 'string' ? value.trim().slice(0, maximum) : '';
}

function agentList(warning) {
  const values = Array.isArray(warning?.affected_agents) ? warning.affected_agents : [];
  return [...new Set(values
    .filter(value => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim().slice(0, 80)))].sort();
}

/**
 * The stable identity of an issue, ignoring which occurrence it is.
 *
 * `source` is the HASHI connection the issue was read from. Two instances can
 * report the same code, component and agents; scoping the identity by the
 * connection keeps their first-seen stamps and dismissals apart.
 */
export function issueBaseKey(warning, source = '') {
  const code = boundedText(warning?.code, 80);
  const component = boundedText(warning?.component, 80);
  if (!code) return '';
  const identity = `${code}:${component}:${agentList(warning).join(',')}`;
  const origin = boundedText(source, 120);
  return origin ? `${origin}|${identity}` : identity;
}

/** The producer's own observation time, when it sends one. */
export function issueObservedAt(warning) {
  return boundedText(warning?.observed_at ?? warning?.details?.observed_at, 40);
}

/** The fixed-length fingerprint for one occurrence of one issue. */
export function issueInstanceFingerprint(base, occurrence = '') {
  const digest = crypto.createHash('sha256')
    .update(`${base}\u0000${occurrence}`)
    .digest('hex');
  return `issue-${digest.slice(0, ISSUE_INSTANCE_LENGTH - 6)}`;
}

export class MinatoIssueDismissals {
  constructor({
    env = process.env,
    stateDir,
    filePath,
    io = fs,
    now = () => new Date().toISOString(),
  } = {}) {
    this.io = io;
    this.now = now;
    this.filePath = filePath
      || path.join(stateDir || env.HASHI_WORKBENCH_STATE_DIR || DEFAULT_STATE_DIR,
        'minato_issue_dismissals.json');
    this.firstSeen = new Map();
    this.entries = null;
  }

  load() {
    if (this.entries) return this.entries;
    this.entries = new Map();
    try {
      const raw = JSON.parse(this.io.readFileSync(this.filePath, 'utf8'));
      const list = Array.isArray(raw?.dismissals) ? raw.dismissals : [];
      for (const entry of list) {
        const instance = boundedText(entry?.instance, INSTANCE_LIMIT);
        if (!instance) continue;
        this.entries.set(instance, {
          instance,
          code: boundedText(entry?.code, 80),
          component: boundedText(entry?.component, 80),
          at: boundedText(entry?.at, 40),
        });
      }
    } catch {
      // Missing or unreadable state just means nothing is dismissed yet; the
      // next dismissal rewrites the file.
    }
    return this.entries;
  }

  persist() {
    const entries = [...this.load().values()].slice(-MAX_ENTRIES);
    this.entries = new Map(entries.map(entry => [entry.instance, entry]));
    const body = JSON.stringify({ schema_version: SCHEMA_VERSION, dismissals: entries }, null, 2);
    try {
      this.io.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const temporary = `${this.filePath}.${process.pid}.tmp`;
      writeDurableFile(temporary, `${body}\n`, { io: this.io });
      this.io.renameSync(temporary, this.filePath);
    } catch {
      // A read-only state directory must not break triage: keep the in-memory
      // dismissal for this process rather than failing the request.
    }
  }

  /** The fingerprint of this occurrence of the issue, on this connection. */
  instanceOf(warning, source = '') {
    const base = issueBaseKey(warning, source);
    if (!base) return '';
    const observed = issueObservedAt(warning);
    if (observed) return issueInstanceFingerprint(base, observed);
    let entry = this.firstSeen.get(base);
    if (!entry) {
      entry = { stamp: this.now(), source };
      this.firstSeen.set(base, entry);
    }
    return issueInstanceFingerprint(base, entry.stamp);
  }

  /**
   * Forget occurrences that are no longer reported, so the next one is new.
   *
   * Scoped to the connection whose read is being settled: a read for one HASHI
   * says nothing about another instance's alerts, and retiring their stamps
   * would hand the next report of that code a new fingerprint — re-showing an
   * alert the reader had already put away.
   */
  retainActive(bases, source = '') {
    const active = bases instanceof Set ? bases : new Set(bases || []);
    for (const [base, entry] of [...this.firstSeen.entries()]) {
      if (entry.source !== source) continue;
      if (!active.has(base)) this.firstSeen.delete(base);
    }
  }

  has(instance) {
    return Boolean(instance) && this.load().has(instance);
  }

  instances() {
    return [...this.load().keys()];
  }

  /**
   * Put away the exact occurrence the reader named. Never derives one: the
   * caller has already checked that the fingerprint is the live one.
   */
  record(instance, { code = '', component = '' } = {}) {
    const key = boundedText(instance, INSTANCE_LIMIT);
    if (!key) return '';
    const entries = this.load();
    entries.delete(key);
    entries.set(key, {
      instance: key,
      code: boundedText(code, 80),
      component: boundedText(component, 80),
      at: this.now(),
    });
    this.persist();
    return key;
  }

  /** Put one occurrence away. Returns the fingerprint that was recorded. */
  dismiss(warning, source = '') {
    const instance = this.instanceOf(warning, source);
    if (!instance) return '';
    return this.record(instance, { code: warning?.code, component: warning?.component });
  }
}