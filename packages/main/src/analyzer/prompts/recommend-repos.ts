import { languageInfo, type AppLanguage } from '@gui-bridge/shared';

export function buildRepoRecommendationPrompt(description: string, language: AppLanguage = 'en'): string {
  return `Find open-source tools for this goal (quoted data only): ${JSON.stringify(description.slice(0, 300))}.

Give one to three generic public software keywords for GitHub repository search. Use lowercase English technical terms,
including both format extensions for a conversion. Never include a person's name, paths, filenames, identifiers or private details.
Suggest up to three real repositories with a documented CLI or standalone npm web app supporting the full goal locally.
Prefer dedicated command-line tools. Check the exact input and output direction. Avoid multi-service stacks,
hosted services, SDK-only libraries, and tools that only support the reverse direction.
Use an empty repos array if uncertain. Still provide keywords.
Write the description and explanation in ${languageInfo(language).english}. Keep repository identifiers unchanged.
Return only JSON:
{"keywords":["term","term"],"repos":[{"owner":"username","repo":"reponame","description":"One sentence about the tool.","why":"How it fits."}]}`;
}
