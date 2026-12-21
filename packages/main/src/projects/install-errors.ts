export function classifyInstallError(message: string): 'network' | 'runtime' | 'analysis' | 'generation' | 'filesystem' | 'unknown' {
  const value = message.toLowerCase();
  if (/network|fetch|clone|github|timeout|enotfound/.test(value)) return 'network';
  if (/docker|homebrew|pip|npm|cargo|install/.test(value)) return 'runtime';
  if (/analy|help|entrypoint/.test(value)) return 'analysis';
  if (/schema|ai|model|api key|generat/.test(value)) return 'generation';
  if (/enoent|eacces|permission|disk|filesystem/.test(value)) return 'filesystem';
  return 'unknown';
}
