export { diagnosticSignals, isDiagnosticSignal } from '@gui-bridge/shared';

/** Clean static command templates, which still may contain hardcoded paths or
 * credentials. Keep CLUI's logical mounts and placeholder names available. */
export function redactCommandTemplate(template: string): string {
  return template.slice(0, 8000)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`<>]+/gi, '[URL]')
    .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+\/=-]+/gi, '[AUTHORIZATION]')
    .replace(/((?:--|\b)[A-Za-z_-]*(?:api[_-]?key|token|password|credential|secret)[A-Za-z_-]*(?:=|:\s*|\s+))(?:"[^"]*"|'[^']*'|[^\s;&|]+)/gi, '$1[SECRET]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[A-Z0-9]{16})\b/g, '[SECRET]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]')
    .replace(/(?:[a-z]:[\\/]|\\\\|~\/|(?<![A-Za-z0-9_}])\/(?!\s))[^\s'"`<>;|&]*/gi, (candidate) =>
      /^\/(?:input|output)(?:\/[A-Za-z0-9_{}.*-]*)*$/.test(candidate) ? candidate : '[PATH]');
}
