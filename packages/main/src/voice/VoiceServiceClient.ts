import * as fs from 'fs';
import * as path from 'path';
import type {
  VoiceTranscribeRequest,
  VoiceTranscriptionJob,
} from '@gui-bridge/shared';

const DEFAULT_SERVICE_URL = 'http://127.0.0.1:8456';

/** Media extensions accepted for transcription. */
const ALLOWED_EXTENSIONS = new Set([
  '.mp3', '.wav', '.m4a', '.mp4', '.flac', '.ogg', '.oga', '.webm', '.aac', '.opus', '.mov',
]);
/** Refuse absurdly large files — they are read fully into memory. */
const MAX_INPUT_BYTES = 2 * 1024 * 1024 * 1024;

function readableError(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

export class VoiceServiceClient {
  readonly serviceUrl: string;

  constructor(serviceUrl = DEFAULT_SERVICE_URL) {
    const url = new URL(serviceUrl);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
      throw new Error('The voice service must use http://127.0.0.1.');
    }
    this.serviceUrl = url.origin;
  }

  async checkHealth(): Promise<{ ok: boolean; serviceUrl: string; error?: string }> {
    try {
      const response = await fetch(`${this.serviceUrl}/health`, {
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) throw new Error(`Service returned HTTP ${response.status}.`);
      return { ok: true, serviceUrl: this.serviceUrl };
    } catch (error) {
      return {
        ok: false,
        serviceUrl: this.serviceUrl,
        error: `Local voice service is unavailable: ${readableError(error)}`,
      };
    }
  }

  async transcribe(request: VoiceTranscribeRequest): Promise<string> {
    if (!fs.existsSync(request.filePath) || !fs.statSync(request.filePath).isFile()) {
      throw new Error('Choose an audio or video file that exists.');
    }
    const extension = path.extname(request.filePath).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(extension)) {
      throw new Error(`“${extension || 'This file type'}” is not a supported audio or video format.`);
    }
    const stat = fs.statSync(request.filePath);
    if (stat.size > MAX_INPUT_BYTES) {
      throw new Error('That file is too large to transcribe (limit is 2 GB).');
    }
    const data = new FormData();
    const bytes = await fs.promises.readFile(request.filePath);
    data.append('file', new Blob([bytes]), path.basename(request.filePath));
    if (request.provider) data.append('provider', request.provider);
    if (request.language?.trim()) data.append('language', request.language.trim());
    if (request.diarize !== undefined) data.append('diarize', String(request.diarize));
    for (const hotword of request.hotwords ?? []) {
      if (hotword.trim()) data.append('hotwords', hotword.trim());
    }

    const response = await fetch(`${this.serviceUrl}/v1/audio/transcriptions`, {
      method: 'POST',
      body: data,
      signal: AbortSignal.timeout(60_000),
    });
    const payload = await this.readJson(response);
    const jobId = typeof payload.jobId === 'string' ? payload.jobId : undefined;
    if (!jobId) throw new Error('Voice service did not return a transcription job ID.');
    return jobId;
  }

  async getTranscription(jobId: string): Promise<VoiceTranscriptionJob> {
    this.assertJobId(jobId);
    const response = await fetch(`${this.serviceUrl}/v1/audio/transcriptions/${encodeURIComponent(jobId)}`, {
      signal: AbortSignal.timeout(10_000),
    });
    const payload = await this.readJson(response);
    return { ...payload, jobId } as unknown as VoiceTranscriptionJob;
  }

  async cancelTranscription(jobId: string): Promise<void> {
    this.assertJobId(jobId);
    const response = await fetch(`${this.serviceUrl}/v1/audio/transcriptions/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Voice service returned HTTP ${response.status}.`);
  }

  private assertJobId(jobId: string): void {
    if (!/^[A-Za-z0-9_-]{8,200}$/.test(jobId)) throw new Error('Invalid transcription job ID.');
  }

  private async readJson(response: Response): Promise<Record<string, unknown>> {
    let payload: Record<string, unknown> = {};
    try { payload = await response.json() as Record<string, unknown>; } catch { /* handled below */ }
    if (!response.ok) {
      const detail = typeof payload.error === 'string' ? payload.error : `HTTP ${response.status}`;
      throw new Error(`Voice service error: ${detail}`);
    }
    return payload;
  }
}
