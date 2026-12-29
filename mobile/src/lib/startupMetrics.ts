export type StartupMark =
  | 'jsStart'
  | 'criticalHydrated'
  | 'firstRender'
  | 'splashHidden'
  | 'endpointResolved'
  | 'firstSessions';

export interface StartupReport {
  jsStartMs: number;
  marks: Partial<Record<StartupMark, number>>;
  deltasMs: Partial<Record<StartupMark, number>>;
}

function nowMs(): number {
  const perf = globalThis.performance;
  if (perf && typeof perf.now === 'function') {
    return perf.now();
  }
  return Date.now();
}

let jsStartMs = nowMs();
const marks: Partial<Record<StartupMark, number>> = {
  jsStart: jsStartMs,
};
let loggedSummaryKey = '';

export function markStartup(name: StartupMark): number {
  const existing = marks[name];
  if (existing !== undefined) return existing;
  const ts = nowMs();
  marks[name] = ts;
  return ts;
}

export function getStartupReport(): StartupReport {
  const deltasMs: Partial<Record<StartupMark, number>> = {};
  for (const [key, ts] of Object.entries(marks) as [StartupMark, number][]) {
    deltasMs[key] = Math.max(0, Math.round((ts - jsStartMs) * 10) / 10);
  }
  return {
    jsStartMs,
    marks: { ...marks },
    deltasMs,
  };
}

export function logStartupSummary(): void {
  if (typeof __DEV__ === 'undefined' || !__DEV__) return;
  const report = getStartupReport();
  const order: StartupMark[] = [
    'criticalHydrated',
    'firstRender',
    'splashHidden',
    'endpointResolved',
    'firstSessions',
  ];
  const parts: string[] = [];
  for (const key of order) {
    const delta = report.deltasMs[key];
    if (delta !== undefined) {
      parts.push(`${key}=${delta}ms`);
    }
  }
  if (parts.length === 0) return;
  const summaryKey = parts.join(' ');
  if (summaryKey === loggedSummaryKey) return;
  loggedSummaryKey = summaryKey;
  console.log(`[startup] ${summaryKey}`);
}

export function resetStartupMetrics(): void {
  jsStartMs = nowMs();
  for (const key of Object.keys(marks) as StartupMark[]) {
    delete marks[key];
  }
  marks.jsStart = jsStartMs;
  loggedSummaryKey = '';
}
