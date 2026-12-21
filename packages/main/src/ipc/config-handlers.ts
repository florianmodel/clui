import {
  IPCChannel,
  type ConfigGetResponse,
  type ConfigSetRequest,
  type ValidateKeyRequest,
  type ValidateKeyResponse,
} from '@gui-bridge/shared';

import { LLMClient } from '../analyzer/LLMClient.js';
import { OpenAIClient } from '../analyzer/OpenAIClient.js';
import { validateCodexKey } from '../analyzer/CodexResponses.js';
import { configManager } from '../config/ConfigManager.js';
import { maskConfigSecrets, sanitizeConfigUpdate } from '../config/llm-config.js';
import type { IpcContext } from './context.js';

/** Reading and changing settings. */
export function registerConfigHandlers(ctx: IpcContext): void {
  const { ipcMain } = ctx;

  // ── config:get ─────────────────────────────────────────────────────────
  // API keys are masked before crossing the IPC boundary — the renderer only
  // ever needs existence/tail info, never plaintext key material.
  ipcMain.handle(IPCChannel.CONFIG_GET, (): ConfigGetResponse => {
    const config = configManager.getConfig();
    return { config: maskConfigSecrets(config), hasApiKey: configManager.hasApiKey() };
  });

  // ── config:set ─────────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.CONFIG_SET, (_event, req: ConfigSetRequest): void => {
    configManager.setConfig(sanitizeConfigUpdate(req));
  });

  // ── config:validateKey ─────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.CONFIG_VALIDATE_KEY,
    async (_event, req: ValidateKeyRequest): Promise<ValidateKeyResponse> => {
      if (req.provider === 'openai') return validateCodexKey(req.apiKey);
      if (req.provider === 'openrouter') return OpenAIClient.validateOpenRouterKey(req.apiKey);
      return LLMClient.validateKey(req.apiKey);
    },
  );
}
