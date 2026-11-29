/** Exported Windows artifacts are never executed by the export feature. */
export interface ExportCandidate {
  candidateId: string;
  repository: string;
  releaseTag: string;
  releaseUrl: string;
  assetName: string;
  size: number;
  format: 'exe' | 'zip';
  target: 'windows-x64';
  upstreamDigest?: string;
  license: string;
  licenseUrl: string;
}

export type ExportJobState = 'queued' | 'downloading' | 'verifying' | 'complete' | 'canceling' | 'canceled' | 'failed' | 'interrupted';

export interface ExportJob {
  jobId: string;
  candidate: ExportCandidate;
  state: ExportJobState;
  sequence: number;
  message: string;
  bytesDownloaded: number;
  createdAt: string;
  updatedAt: string;
  sha256?: string;
  verification?: 'untested-on-windows';
  error?: string;
}

export interface ExportInspectRequest { repository: string }
export interface ExportInspectResponse { ok: boolean; candidate?: ExportCandidate; error?: string }
export interface ExportStartRequest { candidateId: string }
export interface ExportJobRequest { jobId: string }
export interface ExportJobResponse { ok: boolean; job?: ExportJob; error?: string }
export interface ExportListResponse { ok: boolean; jobs: ExportJob[]; error?: string }
export interface ExportSaveResponse { ok: boolean; canceled?: boolean; filePath?: string; error?: string }

export interface ArtifactExportAPI {
  inspect: (req: ExportInspectRequest) => Promise<ExportInspectResponse>;
  start: (req: ExportStartRequest) => Promise<ExportJobResponse>;
  get: (req: ExportJobRequest) => Promise<ExportJobResponse>;
  list: () => Promise<ExportListResponse>;
  cancel: (req: ExportJobRequest) => Promise<ExportJobResponse>;
  save: (req: ExportJobRequest) => Promise<ExportSaveResponse>;
  onProgress: (callback: (job: ExportJob) => void) => () => void;
}
