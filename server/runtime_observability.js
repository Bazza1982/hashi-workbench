import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

function mb(value) { return Number((Number(value || 0) / 1024 / 1024).toFixed(2)); }
function ms(nanoseconds) { return Number((Number(nanoseconds || 0) / 1e6).toFixed(3)); }

/** Low-frequency process health telemetry used to explain pauses without sampling content. */
export function startRuntimeObservability({ debugLog, intervalMs = 30_000 } = {}) {
  if (!debugLog?.record) return { stop() {}, sample() { return null; } };
  const sampleIntervalMs = Math.max(1_000, Number(intervalMs) || 30_000);
  const delay = monitorEventLoopDelay({ resolution: 100 });
  delay.enable();
  let previousElu = performance.eventLoopUtilization();
  let previousCpu = process.cpuUsage();
  let stopped = false;

  const sample = () => {
    if (stopped) return null;
    const memory = process.memoryUsage();
    const elu = performance.eventLoopUtilization(previousElu);
    previousElu = performance.eventLoopUtilization();
    const cpu = process.cpuUsage(previousCpu);
    previousCpu = process.cpuUsage();
    const loggerHealth = debugLog.health?.() || {};
    const details = {
      event_loop_mean_ms: ms(delay.mean),
      event_loop_p50_ms: ms(delay.percentile(50)),
      event_loop_p95_ms: ms(delay.percentile(95)),
      event_loop_p99_ms: ms(delay.percentile(99)),
      event_loop_max_ms: ms(delay.max),
      event_loop_utilization: Number((elu.utilization || 0).toFixed(4)),
      cpu_user_ms: Number((cpu.user / 1000).toFixed(2)),
      cpu_system_ms: Number((cpu.system / 1000).toFixed(2)),
      rss_mb: mb(memory.rss),
      heap_used_mb: mb(memory.heapUsed),
      heap_total_mb: mb(memory.heapTotal),
      external_mb: mb(memory.external),
      logger_queue_depth: loggerHealth.queue_depth ?? null,
      logger_dropped_count: loggerHealth.dropped ?? null,
      logger_write_failure_count: loggerHealth.write_failures ?? null,
    };
    const severity = details.event_loop_max_ms >= 500 || details.logger_write_failure_count > 0
      ? 'warning' : 'info';
    debugLog.record('runtime.health.sample', details, { severity });
    delay.reset();
    return details;
  };

  const timer = setInterval(sample, sampleIntervalMs);
  timer.unref?.();
  debugLog.record('runtime.health.started', { interval_ms: sampleIntervalMs });

  return {
    sample,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      delay.disable();
      debugLog.record('runtime.health.stopped');
    },
  };
}
