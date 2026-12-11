import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  isLocalRemoteUrl,
  remoteUrlPort,
  resolveRemoteCtlPath,
  resolveRemoteHashiRoot,
  resolveRemoteCtlPathFor,
  buildCopyCommand,
  buildDoctorArgv,
  runRemoteDoctor,
  fetchLoopbackRemoteHealth,
  evaluateDoctorBinding,
  repairApplicability,
  routeVerifiedFromStatus,
  probeStatusFromProbe,
  probeDiagnosticsTarget,
  diagnosticsGuidance,
  parseDoctorJsonDocument,
  isWorkbenchTestMode,
} from './hashi_lan_diagnostics.js';

test('loopback remotes are local; foreign LAN hosts are not', () => {
  const addresses = new Set(['127.0.0.1', '::1', 'localhost']);
  assert.equal(isLocalRemoteUrl('http://127.0.0.1:8767', addresses), true);
  assert.equal(isLocalRemoteUrl('http://localhost:8767', addresses), true);
  assert.equal(isLocalRemoteUrl('http://[::1]:8767', addresses), true);
  assert.equal(isLocalRemoteUrl('http://192.168.77.5:8767', addresses), false);
  assert.equal(isLocalRemoteUrl('http://remote-example.local:8767', addresses), false);
  assert.equal(isLocalRemoteUrl('not-a-url', addresses), false);
});

test('the host LAN IP is local so same-host multi-instance targets get the local doctor', () => {
  const addresses = new Set(['127.0.0.1', '::1', 'localhost', '192.168.77.211']);
  assert.equal(isLocalRemoteUrl('http://192.168.77.211:8771', addresses), true);
  assert.equal(isLocalRemoteUrl('http://192.168.77.211:8773', addresses), true);
  assert.equal(isLocalRemoteUrl('http://192.168.77.5:8771', addresses), false);
});

test('controller path resolution never fabricates a path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-diag-'));
  try {
    const ctl = path.join(dir, 'bin', 'hashi_remote_ctl.ps1');
    assert.equal(resolveRemoteCtlPath({}), '');
    assert.equal(resolveRemoteCtlPath({ HASHI_ROOT: dir }), '');
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(ctl, '');
    assert.equal(resolveRemoteCtlPath({ HASHI_ROOT: dir }), ctl);
    assert.equal(resolveRemoteCtlPath({ HASHI_WORKBENCH_HASHI_CTL_PATH: path.join(dir, 'missing.ps1') }), '');
    assert.equal(resolveRemoteHashiRoot({ HASHI_ROOT: dir }), dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('copy commands are quoted and scoped, never contain a hard-coded python path', () => {
  const command = buildCopyCommand({
    ctlPath: 'C:\\HASHI Root\\bin\\hashi_remote_ctl.ps1',
    hashiRoot: 'C:\\HASHI Root',
    repair: true,
  });
  assert.ok(command.startsWith('powershell.exe'));
  assert.ok(command.includes('"C:\\HASHI Root\\bin\\hashi_remote_ctl.ps1"'));
  assert.ok(command.includes('doctor'));
  assert.ok(command.includes('-Repair'));
  assert.ok(command.includes('-OutputFormat'));
  assert.ok(!command.includes('python'));
});

test('doctor argv maps to the real controller contract', () => {
  const argv = buildDoctorArgv({
    ctlPath: 'C:\\H\\bin\\hashi_remote_ctl.ps1',
    hashiRoot: 'C:\\H',
    repair: true,
  });
  assert.deepEqual(argv.slice(1), [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    'C:\\H\\bin\\hashi_remote_ctl.ps1',
    'doctor',
    '-Repair',
    '-OutputFormat',
    'Json',
    '-HashiRoot',
    'C:\\H',
  ]);
});

test('runRemoteDoctor parses one JSON document from a fixture controller', async () => {

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-run-'));

  try {

    const fixture = path.join(dir, 'fake-ctl.ps1');

    fs.writeFileSync(

      fixture,

      'Write-Output (\'{"schema_version":1,"instance_id":"FIXTURE","lan_readiness":{"schema_version":1,"state":"degraded","reason_codes":["firewall_rule_missing"]}}\')\n',

      'utf8',

    );

    const result = await runRemoteDoctor({ ctlPath: fixture, hashiRoot: dir });

    if (process.platform === 'win32') {

      assert.equal(result.ok, true);

      assert.equal(result.parsed.instance_id, 'FIXTURE');

      assert.equal(result.parsed.lan_readiness.state, 'degraded');

    } else {

      // The controller is a Windows-only entry point; non-Windows hosts must

      // fail closed instead of inventing a report (the Linux CI runner is a

      // non-Windows host and cannot execute powershell.exe fixtures).

      assert.equal(result.ok, false);

      assert.equal(result.parsed, null);

      assert.equal(result.reason_code, 'non_windows_platform');

    }

  } finally {

    fs.rmSync(dir, { recursive: true, force: true });

  }

});



test('runRemoteDoctor distinguishes a produced report from a non-zero exit', async () => {

  if (process.platform !== 'win32') return;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-run3-'));

  try {

    const fixture = path.join(dir, 'fake-ctl-exit2.ps1');

    fs.writeFileSync(

      fixture,

      'Write-Output (\'{"schema_version":1,"instance_id":"FIXTURE","lan_readiness":{"schema_version":1,"state":"degraded","reason_codes":["firewall_rule_missing"]}}\')\nexit 2\n',

      'utf8',

    );

    const result = await runRemoteDoctor({ ctlPath: fixture, hashiRoot: dir });

    // A valid JSON report wins even when the doctor exits non-zero to signal

    // a problem; the exit code stays separate evidence.

    assert.equal(result.ok, true);

    assert.equal(result.code, 2);

    assert.equal(result.parsed.instance_id, 'FIXTURE');

  } finally {

    fs.rmSync(dir, { recursive: true, force: true });

  }

});



test('doctor argv and copy commands bind to the selected instance port', () => {

  const argv = buildDoctorArgv({

    ctlPath: 'C:\\H\\bin\\hashi_remote_ctl.ps1',

    hashiRoot: 'C:\\H',

    repair: true,

    port: 8767,

  });

  assert.ok(argv.includes('-Port'));

  assert.equal(argv[argv.indexOf('-Port') + 1], '8767');

  const command = buildCopyCommand({ ctlPath: 'C:\\H\\bin\\hashi_remote_ctl.ps1', hashiRoot: 'C:\\H', port: 8767 });

  assert.ok(command.includes('-Port 8767'));

  assert.equal(remoteUrlPort('http://127.0.0.1:8767'), 8767);

  assert.equal(remoteUrlPort('http://localhost'), null);

});



test('fetchLoopbackRemoteHealth extracts identity and optional lan_readiness', async () => {

  const calls = [];

  const fetchImpl = async (url, options) => {

    calls.push({ url, options });

    return {

      ok: true,

      status: 200,

      json: async () => ({

        ok: true,

        instance: { instance_id: 'HASHI3' },

        lan_readiness: { schema_version: 1, state: 'degraded' },

      }),

    };

  };

  const health = await fetchLoopbackRemoteHealth({

    remoteUrl: 'http://127.0.0.1:8767',

    sharedToken: 'token',

    fetchImpl,

  });

  assert.equal(health.ok, true);

  assert.equal(health.instance_id, 'hashi3');

  assert.equal(health.lan_readiness.state, 'degraded');

  assert.equal(calls.length, 1);

  assert.equal(calls[0].url, 'http://127.0.0.1:8767/health');

});



test('fetchLoopbackRemoteHealth fails closed on network errors', async () => {

  const health = await fetchLoopbackRemoteHealth({

    remoteUrl: 'http://127.0.0.1:8767',

    fetchImpl: async () => { throw new Error('down'); },

  });

  assert.equal(health.ok, false);

  assert.equal(health.instance_id, '');

});



test('binding accepts a matching doctor for the selected instance and port', () => {

  const binding = evaluateDoctorBinding({

    connection: { remote_url: 'http://127.0.0.1:8767' },

    health: { ok: true, instance_id: 'HASHI3', lan_readiness: { listener: { port: 8767 } } },

    doctor: { instance_id: 'HASHI3', remote_port: 8767, local_health: { accepted: true } },

  });

  assert.equal(binding.ok, true);

});



test('binding refuses a controller that governs a different instance', () => {

  const binding = evaluateDoctorBinding({

    connection: { remote_url: 'http://127.0.0.1:8767' },

    health: { ok: true, instance_id: 'HASHI3', lan_readiness: null },

    doctor: { instance_id: 'HASHI5', remote_port: 8767, local_health: { accepted: true } },

  });

  assert.equal(binding.ok, false);

  assert.equal(binding.reason_code, 'instance_binding_mismatch');

});



test('binding refuses a controller whose port differs from the connection', () => {

  const binding = evaluateDoctorBinding({

    connection: { remote_url: 'http://127.0.0.1:8767' },

    health: { ok: true, instance_id: 'HASHI3', lan_readiness: null },

    doctor: { instance_id: 'HASHI3', remote_port: 8768, local_health: { accepted: true } },

  });

  assert.equal(binding.ok, false);

  assert.equal(binding.reason_code, 'instance_port_mismatch');

});



test('binding refuses when the selected instance health cannot be verified', () => {

  const binding = evaluateDoctorBinding({

    connection: { remote_url: 'http://127.0.0.1:8767' },

    health: { ok: false, instance_id: '', lan_readiness: null },

    doctor: { instance_id: 'HASHI3', remote_port: 8767, local_health: { accepted: true } },

  });

  assert.equal(binding.ok, false);

  assert.equal(binding.reason_code, 'instance_health_unverified');

});



test('binding honours the controller own health acceptance evidence', () => {

  const binding = evaluateDoctorBinding({

    connection: { remote_url: 'http://127.0.0.1:8767' },

    health: { ok: true, instance_id: 'HASHI3', lan_readiness: null },

    doctor: {

      instance_id: 'HASHI3',

      remote_port: 8767,

      local_health: { accepted: false, mode: 'wrong_instance', reason: 'belongs to HASHI5' },

    },

  });

  assert.equal(binding.ok, false);

  assert.equal(binding.reason_code, 'instance_health_rejected');

});



test('binding refuses when the reported listener port differs from the connection port', () => {

  const binding = evaluateDoctorBinding({

    connection: { remote_url: 'http://127.0.0.1:8767' },

    health: { ok: true, instance_id: 'HASHI3', lan_readiness: { listener: { port: 8768 } } },

    doctor: { instance_id: 'HASHI3', remote_port: 8767, local_health: { accepted: true } },

  });

  assert.equal(binding.ok, false);

  assert.equal(binding.reason_code, 'instance_listener_port_mismatch');

});

test('runRemoteDoctor reports a non-JSON controller honestly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-run2-'));
  try {
    const fixture = path.join(dir, 'fake-ctl.ps1');
    fs.writeFileSync(fixture, "Write-Output 'not-json'\n", 'utf8');
    const result = await runRemoteDoctor({ ctlPath: fixture });
    assert.equal(result.ok, false);
    assert.equal(result.parsed, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runRemoteDoctor fails closed for a missing controller', async () => {
  const result = await runRemoteDoctor({ ctlPath: 'C:\\missing\\ctl.ps1' });
  assert.equal(result.ok, false);
  assert.equal(result.parsed, null);
});

test('binding refuses a controller whose HASHI root belongs to another instance', () => {
  const binding = evaluateDoctorBinding({
    connection: { remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'HASHI3', lan_readiness: { listener: { port: 8767 } } },
    doctor: { instance_id: 'HASHI3', remote_port: 8767, hashi_root: 'C:\\HASHI5', local_health: { accepted: true } },
    hashiRoot: 'C:\\HASHI3',
  });
  assert.equal(binding.ok, false);
  assert.equal(binding.reason_code, 'controller_root_mismatch');
});

test('binding tolerates matching roots with mixed separators, trailing slash and case', () => {
  const binding = evaluateDoctorBinding({
    connection: { remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'HASHI3', lan_readiness: { listener: { port: 8767 } } },
    doctor: { instance_id: 'HASHI3', remote_port: 8767, hashi_root: 'c:/hashi3/', local_health: { accepted: true } },
    hashiRoot: 'C:\\HASHI3',
  });
  assert.equal(binding.ok, true);
});

test('binding stays neutral when either side does not declare a root', () => {
  const binding = evaluateDoctorBinding({
    connection: { remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'HASHI3', lan_readiness: null },
    doctor: { instance_id: 'HASHI3', remote_port: 8767, local_health: { accepted: true } },
  });
  assert.equal(binding.ok, true);
});

test('runRemoteDoctor honors the deterministic report fixture seam', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-fix-'));
  try {
    const fixturePath = path.join(dir, 'report.json');
    fs.writeFileSync(fixturePath, JSON.stringify({ schema_version: 1, instance_id: 'HASHI3' }), 'utf8');
    const result = await runRemoteDoctor({
      ctlPath: 'C:\missing\ctl.ps1',
      env: { HASHI_WORKBENCH_TEST_MODE: '1', HASHI_WORKBENCH_TEST_DOCTOR_REPORT: fixturePath },
    });
    assert.equal(result.ok, true);
    assert.equal(result.code, 0);
    assert.equal(result.parsed.instance_id, 'HASHI3');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('guidance keeps commands actionable on the target machine', () => {
  const guidance = diagnosticsGuidance({
    connection: { id: 'hashi6', remote_url: 'http://192.0.2.6:8767' },
  });
  assert.ok(guidance.diagnose_command.includes('doctor'));
  assert.ok(guidance.repair_command.includes('-Repair'));
  assert.ok(guidance.note.toLowerCase().includes('uac'));
});

// ── Real PowerShell JSON parsing (P1: whole bounded document, never first line) ──



 test('parseDoctorJsonDocument accepts compact single-line JSON', () => {

  const { parsed, reason_code } = parseDoctorJsonDocument('{"schema_version":1,"instance_id":"HASHI3"}');

  assert.equal(reason_code, '');

  assert.equal(parsed.instance_id, 'HASHI3');

 });



 test('parseDoctorJsonDocument accepts pretty-printed multi-line ConvertTo-Json output', () => {

  const doc = ['{', '  "schema_version": 1,', '  "instance_id": "HASHI3",', '  "lan_readiness": {', '    "state": "degraded"', '  }', '}'].join(String.fromCharCode(10));

  const { parsed, reason_code } = parseDoctorJsonDocument(doc);

  assert.equal(reason_code, '');

  assert.equal(parsed.instance_id, 'HASHI3');

  assert.equal(parsed.lan_readiness.state, 'degraded');

 });



 test('parseDoctorJsonDocument accepts CRLF line endings', () => {

  const doc = '{' + String.fromCharCode(13) + String.fromCharCode(10)

    + '  "schema_version": 1,' + String.fromCharCode(13) + String.fromCharCode(10)

    + '  "instance_id": "HASHI3"' + String.fromCharCode(13) + String.fromCharCode(10)

    + '}' + String.fromCharCode(13) + String.fromCharCode(10);

  const { parsed, reason_code } = parseDoctorJsonDocument(doc);

  assert.equal(reason_code, '');

  assert.equal(parsed.instance_id, 'HASHI3');

 });



 test('parseDoctorJsonDocument preserves UTF-8 and non-English text', () => {

  const doc = ['{', '  "instance_id": "HASHI3",', '  "hashi_root": "C:\\\\Users\\\\林月如\\\\HASHI3"', '}'].join(String.fromCharCode(10));

  const { parsed, reason_code } = parseDoctorJsonDocument(doc);

  assert.equal(reason_code, '');

  assert.equal(parsed.hashi_root, 'C:\\Users\\林月如\\HASHI3');

 });



 test('parseDoctorJsonDocument rejects empty stdout', () => {

  assert.equal(parseDoctorJsonDocument('').reason_code, 'doctor_report_empty');

  assert.equal(parseDoctorJsonDocument('  \r\n\t ').reason_code, 'doctor_report_empty');

 });



 test('parseDoctorJsonDocument rejects malformed and truncated JSON', () => {

  assert.equal(parseDoctorJsonDocument('{"schema_version":1,').reason_code, 'doctor_report_malformed');

  assert.equal(parseDoctorJsonDocument('not-json').reason_code, 'doctor_report_malformed');

  assert.equal(parseDoctorJsonDocument('{broken').reason_code, 'doctor_report_malformed');

  assert.equal(parseDoctorJsonDocument('{"a":1}}').reason_code, 'doctor_report_multiple_documents');

  const full = JSON.stringify({ schema_version: 1, lan_readiness: { state: 'ok' } });

  assert.equal(parseDoctorJsonDocument(full.slice(0, full.length - 4)).reason_code, 'doctor_report_malformed');

 });



 test('parseDoctorJsonDocument rejects multiple JSON documents and surrounding noise', () => {

  assert.equal(parseDoctorJsonDocument('{"a":1}' + String.fromCharCode(10) + '{"b":2}').reason_code, 'doctor_report_multiple_documents');

  assert.equal(parseDoctorJsonDocument('WARNING: something' + String.fromCharCode(10) + '{"a":1}').reason_code, 'doctor_report_malformed');

  assert.equal(parseDoctorJsonDocument('{"a":1}' + String.fromCharCode(10) + 'trailing text').reason_code, 'doctor_report_multiple_documents');

 });



 test('parseDoctorJsonDocument rejects non-object documents', () => {

  assert.equal(parseDoctorJsonDocument('"just a string"').reason_code, 'doctor_report_not_object');

  assert.equal(parseDoctorJsonDocument('[1,2,3]').reason_code, 'doctor_report_not_object');

 });



 test('the test-mode gate honors only explicit values', () => {

  assert.equal(isWorkbenchTestMode({ HASHI_WORKBENCH_TEST_MODE: '1' }), true);

  assert.equal(isWorkbenchTestMode({ HASHI_WORKBENCH_TEST_MODE: 'true' }), true);

  assert.equal(isWorkbenchTestMode({ HASHI_WORKBENCH_TEST_MODE: 'yes' }), true);

  assert.equal(isWorkbenchTestMode({ HASHI_WORKBENCH_TEST_MODE: 'ON' }), true);

  assert.equal(isWorkbenchTestMode({}), false);

  assert.equal(isWorkbenchTestMode({ HASHI_WORKBENCH_TEST_MODE: '0' }), false);

  assert.equal(isWorkbenchTestMode({ HASHI_WORKBENCH_TEST_MODE: '' }), false);

 });



 test('the deterministic fixture is ignored outside explicit test mode', async () => {

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-gate-'));

  try {

    const fixturePath = path.join(dir, 'report.json');

    fs.writeFileSync(fixturePath, JSON.stringify({ schema_version: 1, instance_id: 'HASHI3' }), 'utf8');

    // A stray HASHI_WORKBENCH_TEST_DOCTOR_REPORT without test mode must never

    // substitute a report: the real execution path fails closed instead.

    const result = await runRemoteDoctor({

      ctlPath: 'C:\missing\ctl.ps1',

      env: { HASHI_WORKBENCH_TEST_DOCTOR_REPORT: fixturePath },

    });

    assert.equal(result.parsed, null);

    assert.equal(result.ok, false);

    assert.equal(result.reason_code, process.platform === 'win32' ? 'ctl_path_unresolved' : 'non_windows_platform');

  } finally {

    fs.rmSync(dir, { recursive: true, force: true });

  }

 });



 test('test mode with a malformed fixture fails clearly instead of inventing a report', async () => {

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-badfix-'));

  try {

    const fixturePath = path.join(dir, 'report.json');

    fs.writeFileSync(fixturePath, 'not-json{', 'utf8');

    const result = await runRemoteDoctor({

      ctlPath: 'C:\missing\ctl.ps1',

      env: { HASHI_WORKBENCH_TEST_MODE: '1', HASHI_WORKBENCH_TEST_DOCTOR_REPORT: fixturePath },

    });

    assert.equal(result.parsed, null);

    assert.equal(result.ok, false);

    assert.equal(result.reason_code, process.platform === 'win32' ? 'ctl_path_unresolved' : 'non_windows_platform');

  } finally {

    fs.rmSync(dir, { recursive: true, force: true });

  }

 });



 test('runRemoteDoctor parses real multi-line ConvertTo-Json style output', async () => {

  if (process.platform !== 'win32') return;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-multi-'));

  try {

    const fixture = path.join(dir, 'fake-ctl-multiline.ps1');

    const body = ['{', '    "schema_version":  1,', '    "instance_id":  "HASHI3",', '    "lan_readiness":  {', '        "state":  "degraded"', '    }', '}'].join(String.fromCharCode(10));

    fs.writeFileSync(fixture, "Write-Output ('" + body + "')" + String.fromCharCode(10), 'utf8');

    const result = await runRemoteDoctor({ ctlPath: fixture, hashiRoot: dir });

    assert.equal(result.ok, true);

    assert.equal(result.parsed.instance_id, 'HASHI3');

    assert.equal(result.parsed.lan_readiness.state, 'degraded');

  } finally {

    fs.rmSync(dir, { recursive: true, force: true });

  }

 });



 test('runRemoteDoctor keeps a valid report with exit code 4 (unsuccessful repair evidence)', async () => {

  if (process.platform !== 'win32') return;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-run4-'));

  try {

    const fixture = path.join(dir, 'fake-ctl-exit4.ps1');

    fs.writeFileSync(fixture, 'Write-Output (\'{"schema_version":1,"instance_id":"HASHI3","repair":{"repaired":false,"uac_declined":false,"error":"blocked"}}\')' + String.fromCharCode(10) + 'exit 4' + String.fromCharCode(10), 'utf8');

    const result = await runRemoteDoctor({ ctlPath: fixture, hashiRoot: dir });

    assert.equal(result.ok, true);

    assert.equal(result.code, 4);

    assert.equal(result.parsed.repair.repaired, false);

  } finally {

    fs.rmSync(dir, { recursive: true, force: true });

  }

 });



 test('runRemoteDoctor reports timeouts distinctly', async () => {

  if (process.platform !== 'win32') return;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-timeout-'));

  try {

    const fixture = path.join(dir, 'fake-ctl-slow.ps1');

    fs.writeFileSync(fixture, 'Start-Sleep -Seconds 8' + String.fromCharCode(10) + "Write-Output '{\"schema_version\":1}'" + String.fromCharCode(10), 'utf8');

    const result = await runRemoteDoctor({ ctlPath: fixture, hashiRoot: dir, timeoutMs: 1500 });

    assert.equal(result.ok, false);

    assert.equal(result.timed_out, true);

    assert.equal(result.reason_code, 'doctor_timed_out');

    assert.equal(result.parsed, null);

  } finally {

    fs.rmSync(dir, { recursive: true, force: true });

  }

 });



 test('runRemoteDoctor reports PowerShell launch failures distinctly', async () => {

  if (process.platform !== 'win32') return;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-launch-'));

  try {

    const ctl = path.join(dir, 'bin', 'hashi_remote_ctl.ps1');

    fs.mkdirSync(path.dirname(ctl));

    fs.writeFileSync(ctl, '');

    const result = await runRemoteDoctor({ ctlPath: ctl, powershellExecutable: 'C:\\definitely-missing\\powershell.exe' });

    assert.equal(result.ok, false);

    assert.equal(result.reason_code, 'doctor_launch_failed');

    assert.equal(result.parsed, null);

  } finally {

    fs.rmSync(dir, { recursive: true, force: true });

  }

 });



 test('runRemoteDoctor rejects oversized stdout instead of trusting a truncated document', async () => {

  if (process.platform !== 'win32') return;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-big-'));

  try {

    const fixture = path.join(dir, 'fake-ctl-big.ps1');

    const big = 'x'.repeat(250_000);

    fs.writeFileSync(fixture, "Write-Output ('" + big + "')" + String.fromCharCode(10), 'utf8');

    const result = await runRemoteDoctor({ ctlPath: fixture, hashiRoot: dir });

    assert.equal(result.ok, false);

    assert.equal(result.output_truncated, true);

    assert.equal(result.reason_code, 'doctor_output_truncated');

    assert.equal(result.parsed, null);

  } finally {

    fs.rmSync(dir, { recursive: true, force: true });

  }

 });



 // ── Three-way binding: verified / unverified_local / conflicting ──



 test('an unreachable Remote with consistent local evidence is an unverified local diagnosis', () => {

  const binding = evaluateDoctorBinding({

    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },

    health: { ok: false, instance_id: '', lan_readiness: null },

    doctor: {

      instance_id: 'HASHI3',

      remote_port: 8767,

      hashi_root: 'C:\\HASHI3',

      lan_readiness: { listener: { port: 8767 } },

      local_health: { accepted: true },

    },

    hashiRoot: 'C:\\HASHI3',

  });

  assert.equal(binding.ok, false);

  assert.equal(binding.verdict, 'unverified_local');

  assert.equal(binding.reason_code, 'instance_health_unverified');

 });



 test('an offline report for another instance is a conflict, never unverified', () => {

  const binding = evaluateDoctorBinding({

    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },

    health: { ok: false, instance_id: '', lan_readiness: null },

    doctor: { instance_id: 'HASHI5', remote_port: 8767, local_health: { accepted: true } },

  });

  assert.equal(binding.verdict, 'conflicting');

  assert.equal(binding.reason_code, 'instance_binding_mismatch');

 });



 test('an offline report on the wrong port is a conflict', () => {

  const binding = evaluateDoctorBinding({

    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },

    health: { ok: false, instance_id: '', lan_readiness: null },

    doctor: { instance_id: 'HASHI3', remote_port: 8768, local_health: { accepted: true } },

  });

  assert.equal(binding.verdict, 'conflicting');

  assert.equal(binding.reason_code, 'instance_port_mismatch');

 });



 test('a known endpoint owner contradicts an offline report from another instance', () => {

  const binding = evaluateDoctorBinding({

    connection: { remote_url: 'http://127.0.0.1:8767' },

    health: { ok: false, instance_id: '', lan_readiness: null },

    doctor: { instance_id: 'HASHI5', remote_port: 8767, local_health: { accepted: true } },

    knownEndpointOwner: 'hashi3',

  });

  assert.equal(binding.verdict, 'conflicting');

  assert.equal(binding.reason_code, 'endpoint_owner_mismatch');

 });



 test('an offline report with a listener on another port is a conflict', () => {

  const binding = evaluateDoctorBinding({

    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },

    health: { ok: false, instance_id: '', lan_readiness: null },

    doctor: {

      instance_id: 'HASHI3',

      remote_port: 8767,

      lan_readiness: { listener: { port: 8768 } },

      local_health: { accepted: true },

    },

  });

  assert.equal(binding.verdict, 'conflicting');

  assert.equal(binding.reason_code, 'instance_listener_port_mismatch');

 });



 test('a verified binding is the only verdict that permits attribution', () => {

  const binding = evaluateDoctorBinding({

    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },

    health: { ok: true, instance_id: 'HASHI3', lan_readiness: { listener: { port: 8767 } } },

    doctor: { instance_id: 'HASHI3', remote_port: 8767, local_health: { accepted: true } },

  });

  assert.equal(binding.ok, true);

  assert.equal(binding.verdict, 'verified');

 });

test('an unreachable doctor local health is not an identity conflict', () => {
  const binding = evaluateDoctorBinding({
    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },
    health: { ok: false, instance_id: '', lan_readiness: null },
    doctor: {
      instance_id: 'HASHI3',
      remote_port: 8767,
      local_health: { accepted: false, mode: 'unreachable', reason: 'Remote health is unreachable' },
    },
  });
  assert.equal(binding.ok, false);
  assert.equal(binding.verdict, 'unverified_local');
  assert.equal(binding.reason_code, 'instance_health_unverified');
});

// â”€â”€ Three-way identity binding: saved connection / health / doctor â”€â”€

test('A selected, health A, doctor A is verified', () => {
  const binding = evaluateDoctorBinding({
    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'HASHI3', lan_readiness: { listener: { port: 8767 } } },
    doctor: { instance_id: 'HASHI3', remote_port: 8767, local_health: { accepted: true } },
  });
  assert.equal(binding.ok, true);
  assert.equal(binding.verdict, 'verified');
});

test('A selected, health B, doctor B is a conflict', () => {
  const binding = evaluateDoctorBinding({
    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'HASHI5', lan_readiness: null },
    doctor: { instance_id: 'HASHI5', remote_port: 8767, local_health: { accepted: true } },
  });
  assert.equal(binding.verdict, 'conflicting');
  assert.equal(binding.reason_code, 'selected_connection_identity_mismatch');
});

test('A selected, health A, doctor B is a conflict', () => {
  const binding = evaluateDoctorBinding({
    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'HASHI3', lan_readiness: null },
    doctor: { instance_id: 'HASHI5', remote_port: 8767, local_health: { accepted: true } },
  });
  assert.equal(binding.verdict, 'conflicting');
  assert.equal(binding.reason_code, 'instance_binding_mismatch');
});

test('A selected, health B, doctor A is a conflict', () => {
  const binding = evaluateDoctorBinding({
    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'HASHI5', lan_readiness: null },
    doctor: { instance_id: 'HASHI3', remote_port: 8767, local_health: { accepted: true } },
  });
  assert.equal(binding.verdict, 'conflicting');
  assert.equal(binding.reason_code, 'selected_connection_identity_mismatch');
});

test('A selected, health unavailable, doctor A stays an unverified local diagnosis', () => {
  const binding = evaluateDoctorBinding({
    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },
    health: { ok: false, instance_id: '', lan_readiness: null },
    doctor: { instance_id: 'HASHI3', remote_port: 8767, local_health: { accepted: true } },
  });
  assert.equal(binding.verdict, 'unverified_local');
});

test('A selected, health unavailable, doctor B is a conflict', () => {
  const binding = evaluateDoctorBinding({
    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },
    health: { ok: false, instance_id: '', lan_readiness: null },
    doctor: { instance_id: 'HASHI5', remote_port: 8767, local_health: { accepted: true } },
  });
  assert.equal(binding.verdict, 'conflicting');
  assert.equal(binding.reason_code, 'instance_binding_mismatch');
});

test('same instance id but a different port is a conflict', () => {
  const binding = evaluateDoctorBinding({
    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'HASHI3', lan_readiness: null },
    doctor: { instance_id: 'HASHI3', remote_port: 8768, local_health: { accepted: true } },
  });
  assert.equal(binding.verdict, 'conflicting');
  assert.equal(binding.reason_code, 'instance_port_mismatch');
});

test('a wrong controller root still refuses repair even when ids match', () => {
  const binding = evaluateDoctorBinding({
    connection: { id: 'hashi3', remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'HASHI3', lan_readiness: null },
    doctor: { instance_id: 'HASHI3', remote_port: 8767, hashi_root: 'C:\\HASHI5', local_health: { accepted: true } },
    hashiRoot: 'C:\\HASHI3',
  });
  assert.equal(binding.verdict, 'conflicting');
  assert.equal(binding.reason_code, 'controller_root_mismatch');
});

test('a connection id differing only by case is still a verified binding', () => {
  const binding = evaluateDoctorBinding({
    connection: { id: 'HASHI3', remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'hashi3', lan_readiness: null },
    doctor: { instance_id: 'Hashi3', remote_port: 8767, local_health: { accepted: true } },
  });
  assert.equal(binding.ok, true);
});

test('a legacy connection without a saved id keeps the previous behaviour', () => {
  const binding = evaluateDoctorBinding({
    connection: { remote_url: 'http://127.0.0.1:8767' },
    health: { ok: true, instance_id: 'HASHI3', lan_readiness: null },
    doctor: { instance_id: 'HASHI3', remote_port: 8767, local_health: { accepted: true } },
  });
  assert.equal(binding.ok, true);
});

test('per-instance controller roots resolve only when the controller script exists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-lan-diag-roots-'));
  try {
    const rootA = path.join(dir, 'HASHI5');
    const rootB = path.join(dir, 'HASHI6');
    for (const root of [rootA, rootB]) {
      fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(root, 'bin', 'hashi_remote_ctl.ps1'), '');
    }
    const env = {
      HASHI_WORKBENCH_LOCAL_INSTANCE_ROOTS: JSON.stringify({ HASHI5: rootA, hashi6: rootB }),
      HASHI_ROOT: rootA,
    };
    const a = resolveRemoteCtlPathFor('HASHI5', env);
    assert.equal(a.ctlPath, path.join(rootA, 'bin', 'hashi_remote_ctl.ps1'));
    assert.equal(a.hashiRoot, rootA);
    const b = resolveRemoteCtlPathFor('hashi6', env);
    assert.equal(b.ctlPath, path.join(rootB, 'bin', 'hashi_remote_ctl.ps1'));
    assert.equal(b.hashiRoot, rootB);
    // Unknown instance falls back to the single-root default, never fabricates.
    const fallback = resolveRemoteCtlPathFor('hashi9', env);
    assert.equal(fallback.ctlPath, path.join(rootA, 'bin', 'hashi_remote_ctl.ps1'));
    // Invalid JSON and missing script never produce a path.
    assert.equal(resolveRemoteCtlPathFor('HASHI5', { HASHI_WORKBENCH_LOCAL_INSTANCE_ROOTS: '{nope' }).ctlPath, '');
    const mappedMissing = resolveRemoteCtlPathFor('HASHI5', {
      HASHI_WORKBENCH_LOCAL_INSTANCE_ROOTS: JSON.stringify({ HASHI5: path.join(dir, 'absent') }),
    });
    assert.equal(mappedMissing.ctlPath, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repair applicability requires a confirmed, fixable firewall fault', () => {
  const base = {
    binding: { ok: true, verdict: 'verified', reason_code: 'binding_verified' },
    ctlPath: 'C:\\HASHI\\bin\\hashi_remote_ctl.ps1',
    local: true,
    doctor: { lan_readiness: { firewall: { state: 'degraded', reason_code: 'firewall_rule_missing' } } },
  };
  if (process.platform !== 'win32') {
    assert.deepEqual(repairApplicability(base), { applicable: false, reason: 'repair_unavailable_manual_only' });
    return;
  }
  assert.deepEqual(repairApplicability(base), { applicable: true, reason: 'repairable_firewall_issue' });
  for (const reasonCode of ['firewall_rule_disabled', 'firewall_rule_port_mismatch', 'firewall_remote_address_mismatch', 'firewall_profile_mismatch']) {
    const candidate = structuredClone(base);
    candidate.doctor.lan_readiness.firewall.reason_code = reasonCode;
    assert.equal(repairApplicability(candidate).applicable, true, reasonCode + ' is repairable');
  }
  const nonFixable = structuredClone(base);
  nonFixable.doctor.lan_readiness.firewall.reason_code = 'firewall_explicitly_blocked';
  assert.deepEqual(repairApplicability(nonFixable), { applicable: false, reason: 'firewall_issue_not_auto_repairable' });
  const policyUnverified = structuredClone(base);
  policyUnverified.doctor.lan_readiness.firewall.reason_code = 'firewall_policy_unverified';
  assert.equal(repairApplicability(policyUnverified).applicable, false);
  const healthy = structuredClone(base);
  healthy.doctor.lan_readiness.firewall = { state: 'ok', reason_code: 'firewall_ok' };
  assert.deepEqual(repairApplicability(healthy), { applicable: false, reason: 'nothing_to_repair' });
  const noReport = structuredClone(base);
  delete noReport.doctor.lan_readiness.firewall;
  assert.deepEqual(repairApplicability(noReport), { applicable: false, reason: 'nothing_to_repair' });
  const unverified = { ...base, binding: { ok: false, verdict: 'unverified_local', reason_code: 'health_unreachable' } };
  assert.deepEqual(repairApplicability(unverified), { applicable: false, reason: 'repair_unavailable_unverified' });
  const conflicting = { ...base, binding: { ok: false, verdict: 'conflicting', reason_code: 'instance_binding_mismatch' } };
  assert.deepEqual(repairApplicability(conflicting), { applicable: false, reason: 'repair_unavailable_conflicting' });
  assert.deepEqual(repairApplicability({ ...base, ctlPath: '' }), { applicable: false, reason: 'repair_unavailable_manual_only' });
  assert.deepEqual(repairApplicability({ ...base, local: false }), { applicable: false, reason: 'repair_unavailable_manual_only' });
});

test('probe status projection is honest for every probe outcome', () => {
  const connection = { id: 'HASHI6', remote_url: 'http://127.0.0.1:8766' };
  const now = Date.parse('2026-11-22T00:00:00Z');
  const ok = probeStatusFromProbe({
    online: true, authenticated: true, reachable: true, workbench_online: true,
    hashi_status: 'active', latency_ms: 5, status: 200, instance: { instance_id: 'hashi6' },
  }, connection, now);
  assert.equal(ok.gateway_status, 'ready');
  assert.equal(ok.instance_online, true);
  assert.equal(ok.remote_authenticated, true);
  assert.equal(ok.reason_code, 'authenticated_gateway_ready');
  // The Core lifecycle the gateway reported survives the projection; dropping
  // it made a deep run erase a known Core state on the panel.
  assert.equal(ok.hashi_status, 'active');
  // A stopped Core is still carried with a ready gateway: the two facts are
  // independent.
  const stoppedCore = probeStatusFromProbe({
    online: true, authenticated: true, reachable: true, workbench_online: false,
    hashi_status: 'inactive', instance: { instance_id: 'hashi6' },
  }, connection, now);
  assert.equal(stoppedCore.gateway_status, 'ready');
  assert.equal(stoppedCore.hashi_status, 'inactive');
  // Values outside the contract are not invented.
  assert.equal(probeStatusFromProbe({
    online: true, authenticated: true, reachable: true, hashi_status: 'bogus',
    instance: { instance_id: 'hashi6' },
  }, connection, now).hashi_status, undefined);
  const wrongIdentity = probeStatusFromProbe({
    online: true, authenticated: true, reachable: true, workbench_online: true,
    hashi_status: 'active', can_start_hashi: true,
    instance: { instance_id: 'hashi5' },
  }, connection, now);
  assert.equal(wrongIdentity.gateway_status, 'identity_mismatch');
  assert.equal(wrongIdentity.reason_code, 'instance_identity_mismatch');
  // The Core lifecycle belongs to whichever instance answered. A mismatched
  // answer must not paint the selected card's Core row with another
  // instance's state, so those fields are only adopted after the identity of
  // the responder is confirmed.
  assert.equal(wrongIdentity.hashi_status, undefined);
  assert.equal(wrongIdentity.can_start_hashi, undefined);
  const authFailed = probeStatusFromProbe({
    online: false, authenticated: false, reachable: true, failure_layer: 'remote_authentication', status: 401,
  }, connection, now);
  assert.equal(authFailed.gateway_status, 'authentication_failed');
  assert.equal(authFailed.instance_online, true);
  const offline = probeStatusFromProbe({
    online: false, authenticated: false, reachable: false, failure_layer: 'transport',
    error_code: 'hashi_connection_unreachable',
  }, connection, now);
  assert.equal(offline.gateway_status, 'offline');
  assert.equal(offline.reason_code, 'hashi_connection_unreachable');
  assert.equal(offline.instance_online, false);
  // No credential means no request was issued at all, which is a local gap,
  // not evidence that the target is unreachable or broken.
  const missingCredential = probeStatusFromProbe({
    online: false, authenticated: false, reachable: false, requested: false,
    failure_layer: 'credential', error_code: 'hashi_shared_token_missing',
  }, connection, now);
  assert.equal(missingCredential.gateway_status, 'unknown');
  assert.equal(missingCredential.reason_code, 'probe_unavailable_shared_token_missing');
  assert.equal(missingCredential.instance_online, false);
  const none = probeStatusFromProbe(null, connection, now);
  assert.equal(none.gateway_status, 'unknown');
  assert.equal(none.reason_code, 'probe_not_run');
});

test('a bounded diagnostics probe never claims success it could not run', async () => {
  const status = await probeDiagnosticsTarget({
    probe: async () => {
      const error = new Error('shared token missing');
      error.code = 'hashi_shared_token_missing';
      throw error;
    },
  }, { id: 'HASHI6', remote_url: 'http://127.0.0.1:8766' });
  assert.equal(status.gateway_status, 'unknown');
  assert.equal(status.reason_code, 'probe_unavailable_shared_token_missing');
  assert.equal(status.instance_online, false);
});

test('guidance commands carry an honest template flag when the controller path is unknown', () => {
  const template = diagnosticsGuidance({ connection: { id: 'HASHI6', remote_url: 'http://192.168.77.5:8766' }, port: 8766 });
  assert.equal(template.command_is_template, true);
  assert.ok(template.diagnose_command.includes('C:\\path\\to\\HASHI'));
  const real = diagnosticsGuidance({ connection: { id: 'HASHI6', remote_url: 'http://127.0.0.1:8766' }, ctlPath: 'C:\\HASHI\\bin\\hashi_remote_ctl.ps1', hashiRoot: 'C:\\HASHI', port: 8766 });
  assert.equal(real.command_is_template, false);
  assert.ok(!real.diagnose_command.includes('path\\to'));
  assert.ok(real.diagnose_command.includes('-Port 8766'));
  assert.ok(real.repair_command.includes('-Repair'));
});

test('route evidence only counts when the gateway authenticated an online instance', () => {
  assert.equal(routeVerifiedFromStatus({ gateway_status: 'ready', instance_online: true }), true);
  assert.equal(routeVerifiedFromStatus({ gateway_status: 'ready' }), false);
  assert.equal(routeVerifiedFromStatus({ instance_online: true }), false);
  assert.equal(routeVerifiedFromStatus({ gateway_status: 'offline', instance_online: true }), false);
  assert.equal(routeVerifiedFromStatus({ gateway_status: 'retrying', instance_online: null }), false);
  assert.equal(routeVerifiedFromStatus(null), false);
});

test('a reachable target never advertises a firewall repair', () => {
  const base = {
    binding: { ok: true },
    doctor: {
      lan_readiness: {
        firewall: { state: 'degraded', reason_code: 'firewall_rule_missing' },
      },
    },
    ctlPath: 'C:\\HASHI\\bin\\hashi_remote_ctl.ps1',
    local: true,
  };
  // Same diagnosis, but the selected instance authenticated from this PC on
  // the exact port: the rule name mismatch is not a missing rule.
  assert.deepEqual(
    repairApplicability({ ...base, routeVerified: true }),
    { applicable: false, reason: 'route_verified_no_repair_needed' },
  );
  // Without verified route evidence the existing repair path is unchanged.
  // The repair command is a Windows script, so this half of the card is only
  // meaningful where it could run; the route-verified verdict above does not
  // depend on the host and is asserted on every platform.
  if (process.platform !== 'win32') {
    assert.deepEqual(repairApplicability(base), { applicable: false, reason: 'repair_unavailable_manual_only' });
    return;
  }
  assert.deepEqual(repairApplicability(base), { applicable: true, reason: 'repairable_firewall_issue' });
});
