import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const unavailable = () => ({
  available: false, name: null, vendor: null, status: 'Unavailable',
  npu: { available: false, name: null, status: 'Unavailable' },
});

function vendor(name = '') {
  if (/nvidia/i.test(name)) return 'NVIDIA';
  if (/amd|radeon/i.test(name)) return 'AMD';
  if (/intel/i.test(name)) return 'Intel';
  if (/apple/i.test(name)) return 'Apple';
  return 'Unknown';
}

/** Hardware discovery is slow; keep it off the HTTP request's critical path. */
export function createGpuSampler({ platform = process.platform, run = execute, now = Date.now, ttlMs = 5000 } = {}) {
  let snapshot = unavailable();
  let sampledAt = -Infinity;
  let pending = null;
  const command = async (file, args, timeout = 5000) => {
    const result = await run(file, args, { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 1024 * 1024 });
    return String(result.stdout || '').trim();
  };

  async function sample() {
    if (platform === 'win32') {
      const raw = await command('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "$gpu = Get-CimInstance Win32_VideoController | Select-Object -First 1 Name,AdapterCompatibility,Status; "
        + "$npu = Get-PnpDevice | Where-Object { $_.Class -eq 'ComputeAccelerator' } | Select-Object -First 1 FriendlyName,Class,Status; "
        + '[pscustomobject]@{ gpu = $gpu; npu = $npu } | ConvertTo-Json -Depth 4 -Compress']);
      const parsed = JSON.parse(raw);
      return {
        available: Boolean(parsed.gpu?.Name), name: parsed.gpu?.Name || null,
        vendor: parsed.gpu?.AdapterCompatibility || null, status: parsed.gpu?.Status || 'Unknown',
        npu: { available: Boolean(parsed.npu?.FriendlyName), name: parsed.npu?.FriendlyName || null,
          status: parsed.npu?.Status || 'Unknown' },
      };
    }
    if (platform === 'darwin') {
      const raw = await command('system_profiler', ['SPDisplaysDataType'], 8000);
      const name = raw.match(/Chipset Model:\s*(.+)/)?.[1]?.trim() || null;
      let apple = false;
      try { apple = (await command('sysctl', ['-n', 'machdep.cpu.brand_string'], 2000)).includes('Apple'); } catch {}
      return { available: Boolean(name), name: name || 'Apple Integrated GPU', vendor: vendor(name || ''),
        status: name ? 'OK' : 'Integrated',
        npu: { available: apple, name: apple ? 'Apple Neural Engine' : null, status: apple ? 'Available' : 'Unavailable' } };
    }
    let name = '';
    try { name = (await command('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], 3000)).split('\n')[0]; } catch {}
    if (!name) {
      try { name = (await command('lspci', [], 3000)).split('\n').find((line) => /vga/i.test(line))?.split(':').pop()?.trim() || ''; } catch {}
    }
    return { ...unavailable(), available: Boolean(name), name: name || 'Unknown', vendor: vendor(name),
      status: name ? 'OK' : 'Unavailable' };
  }

  function refresh() {
    if (pending) return pending;
    if (now() - sampledAt < ttlMs) return Promise.resolve(snapshot);
    pending = sample().catch(() => unavailable()).then((value) => {
      snapshot = value;
      sampledAt = now();
      pending = null;
      return snapshot;
    });
    return pending;
  }

  return { read() { void refresh(); return snapshot; }, refresh };
}
