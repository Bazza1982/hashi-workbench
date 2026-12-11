import fs from 'node:fs';
import path from 'node:path';

function appendOwnerOnly(filePath, record) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const handle = fs.openSync(filePath, 'a', 0o600);
  try { fs.writeFileSync(handle, `${JSON.stringify(record)}\n`, 'utf8'); fs.fsyncSync(handle); }
  finally { fs.closeSync(handle); }
  try { fs.chmodSync(filePath, 0o600); } catch {}
}

export class MinatoOperationLedger {
  constructor({ root, now, retentionDays = 31 } = {}) {
    if (!root) throw new TypeError('MinatoOperationLedger requires root');
    this.root = path.join(path.resolve(root), 'operations');
    this.now = typeof now === 'function' ? now : () => new Date().toISOString();
    this.retentionDays = Math.max(1, Math.min(Number(retentionDays) || 31, 366));
  }
  files() {
    if (!fs.existsSync(this.root)) return [];
    return fs.readdirSync(this.root).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
      .sort().reverse().slice(0, this.retentionDays).map((name) => path.join(this.root, name));
  }
  find(invocationId, caller) {
    for (const file of this.files()) {
      let lines = [];
      try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).reverse(); } catch {}
      for (const line of lines) {
        try {
          const record = JSON.parse(line);
          if (record.invocation_id === invocationId
            && record.principal_type === caller.principal_type
            && record.principal_id === caller.principal_id) return record;
        } catch {}
      }
    }
    return null;
  }
  record(value) {
    const timestamp = this.now();
    const record = {
      schema: 'hashi_minato_operation_receipt/v1',
      invocation_id: value.invocation_id,
      operation_id: value.operation_id,
      request_hash: value.request_hash,
      risk: value.risk,
      principal_type: value.caller.principal_type,
      principal_id: value.caller.principal_id,
      status: value.status || 'completed',
      timestamp,
    };
    appendOwnerOnly(path.join(this.root, `${timestamp.slice(0, 10)}.jsonl`), record);
    if (fs.existsSync(this.root)) {
      const expired = fs.readdirSync(this.root).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
        .sort().reverse().slice(this.retentionDays);
      for (const name of expired) { try { fs.unlinkSync(path.join(this.root, name)); } catch {} }
    }
    return record;
  }
}
