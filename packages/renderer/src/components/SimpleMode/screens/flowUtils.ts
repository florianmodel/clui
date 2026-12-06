/** Shared helpers for the find / set up / open flow screens. */

export function isMissingKeyError(text: string | undefined | null): boolean {
  if (!text) return false;
  return /api key|key (is )?(missing|not set)|no key|add one in settings/i.test(text);
}

export function isRateLimitError(text: string | undefined | null): boolean {
  return !!text && /rate.?limit|too many requests|\b429\b/i.test(text);
}

/** Exact cancel results the install pipeline emits (ProjectManager, WebAppRuntime, tool installers). */
const CANCEL_MESSAGES = [
  /^Installation canceled\.?$/,
  /^Installation canceled \u2014 repository scripts were not approved\.?$/,
  /^Tool install canceled$/,
  /^Tool download canceled$/,
];

export function isCancelMessage(text: string | undefined | null): boolean {
  const t = text?.trim();
  return !!t && CANCEL_MESSAGES.some((re) => re.test(t));
}
