/** Source builds run only in a user-owned GitHub Actions repository. */
export interface SourceBuildSettings {
  repository: string;
  ref: string;
  hasToken: boolean;
}
export interface SourceBuildConfigureRequest { repository: string; ref: string; token?: string }
export type SourceBuildRecipe = 'yt-dlp' | 'fzf';
export interface SourceBuildRequest { recipe: SourceBuildRecipe; commit: string }
export type SourceBuildState = 'dispatching' | 'queued' | 'running' | 'canceling' | 'canceled' | 'complete' | 'failed' | 'interrupted';
export interface SourceBuildJob {
  jobId: string;
  recipe: SourceBuildRecipe;
  repository: string;
  commit: string;
  state: SourceBuildState;
  message: string;
  createdAt: string;
  updatedAt: string;
  runId?: number;
  runUrl?: string;
}
export interface SourceBuildAPI {
  settings: () => Promise<{ ok: boolean; settings?: SourceBuildSettings; error?: string }>;
  configure: (req: SourceBuildConfigureRequest) => Promise<{ ok: boolean; settings?: SourceBuildSettings; error?: string }>;
  start: (req: SourceBuildRequest) => Promise<{ ok: boolean; job?: SourceBuildJob; error?: string }>;
  list: () => Promise<{ ok: boolean; jobs: SourceBuildJob[]; error?: string }>;
  refresh: (req: { jobId: string }) => Promise<{ ok: boolean; job?: SourceBuildJob; error?: string }>;
  cancel: (req: { jobId: string }) => Promise<{ ok: boolean; job?: SourceBuildJob; error?: string }>;
  openRun: (req: { jobId: string }) => Promise<{ ok: boolean; error?: string }>;
  saveWorkflow: () => Promise<{ ok: boolean; canceled?: boolean; filePath?: string; error?: string }>;
}
