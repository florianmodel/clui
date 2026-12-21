import {
  IPCChannel,
  type GithubSearchRequest,
  type GithubSearchResponse,
  type GithubRecommendRequest,
  type GithubRecommendResponse,
  type WorkflowAddRequest,
  type WorkflowAddResponse,
  type WorkflowFillRequest,
  type WorkflowFillResponse,
  type Workflow,
  matchCatalogJob,
} from '@gui-bridge/shared';

import { isDeepStrictEqual } from 'node:util';
import { appLanguage } from '../language.js';
import type { LLMClient } from '../analyzer/LLMClient.js';
import type { OpenAIClient } from '../analyzer/OpenAIClient.js';
import { buildAddWorkflowPrompt } from '../analyzer/prompts/add-workflow.js';
import { planRecommendations } from '../analyzer/ToolPlanner.js';
import { buildFormFillPrompt } from '../analyzer/prompts/fill-form.js';
import { configManager } from '../config/ConfigManager.js';
import { hasLLMKey } from '../config/llm-config.js';
import { assertMainFrameSender } from './security.js';
import { githubClient, makeLLMClient, validateSchemaWarnings, type IpcContext } from './context.js';

/** Finding tools and jobs: GitHub search and recommendations, adding a job, filling its form. */
export function registerDiscoveryHandlers(ctx: IpcContext): void {
  const { ipcMain, getWindow, projectManager } = ctx;

  // ── github:search ──────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.GITHUB_SEARCH,
    async (_event, req: GithubSearchRequest): Promise<GithubSearchResponse> => {
      return githubClient.search(req.query);
    },
  );

  // ── workflow:add ────────────────────────────────────────────────────────
  // LLM checks feasibility and generates a new Workflow for an installed project.
  ipcMain.handle(
    IPCChannel.WORKFLOW_ADD,
    async (event, req: WorkflowAddRequest): Promise<WorkflowAddResponse> => {
      try {
        const meta = projectManager.getMeta(req.projectId);
        const original = projectManager.getSchema(req.projectId);
        if (!meta || !original) return { ok: false, error: 'This tool has no saved setup.' };
        const match = matchCatalogJob(req.description);
        if (match?.projectId === meta.projectId.toLowerCase()) {
          const existing = original.workflows.find(job => job.id === match.workflow.id);
          if (existing) {
            if (!isDeepStrictEqual({ network: false, ...existing.execute }, { network: false, ...match.workflow.execute }) ||
                !isDeepStrictEqual(existing.steps, match.workflow.steps)) {
              return { ok: false, error: 'A different job already has this name. Reinstall this tool to restore its built-in jobs.' };
            }
            return { ok: true, schema: original, workflowId: existing.id };
          }
          const schema = await projectManager.saveEditedSchema(meta, original, {
            ...original, workflows: [...original.workflows, match.workflow],
          });
          return { ok: true, schema, workflowId: match.workflow.id };
        }
        const config = configManager.getConfig();
        if (!hasLLMKey(config) && !config.mockMode) {
          return { ok: false, error: 'No API key configured. Add one in Settings.' };
        }
        const llmClient = makeLLMClient(config);
        if (!('rawComplete' in llmClient)) {
          return { ok: false, error: 'Mock mode does not support workflow generation.' };
        }
        const raw = await (llmClient as LLMClient | OpenAIClient).rawComplete(buildAddWorkflowPrompt(req.description, original, appLanguage()));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let parsed: any;
        try {
          const trimmed = raw.replace(/^```json\s*/m, '').replace(/```\s*$/m, '').trim();
          const firstBrace = trimmed.indexOf('{');
          const lastBrace = trimmed.lastIndexOf('}');
          parsed = JSON.parse(firstBrace === -1 || lastBrace === -1 ? '{}' : trimmed.slice(firstBrace, lastBrace + 1));
        } catch {
          return { ok: false, error: 'AI returned malformed JSON for workflow generation. Please try again.' };
        }

        if (parsed.feasible === false) {
          return { ok: true, infeasible: (parsed.reason as string) ?? 'Not feasible for this tool.' };
        }

        if (parsed.feasible === true && typeof parsed.existingId === 'string' &&
            original.workflows.some(w => w.id === parsed.existingId)) {
          return { ok: true, schema: original, workflowId: parsed.existingId };
        }
        if (parsed.feasible !== true || !parsed.workflow || original.workflows.some(w => w.id === parsed.workflow.id)) {
          return { ok: false, error: 'Unexpected response from AI.' };
        }

        const updatedSchema = {
          ...original,
          workflows: [...original.workflows, parsed.workflow as Workflow],
        };

        const warnings = validateSchemaWarnings(updatedSchema);
        if (warnings.length > 0) {
          return { ok: false, error: `AI returned an invalid workflow: ${warnings.join('; ')}` };
        }

        const schema = await projectManager.saveEditedSchema(meta, original, updatedSchema);
        return { ok: true, schema, workflowId: parsed.workflow.id };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── github:recommend ────────────────────────────────────────────────────
  // LLM suggests GitHub repos matching a natural-language description.
  ipcMain.handle(
    IPCChannel.GITHUB_RECOMMEND,
    async (event, req: GithubRecommendRequest): Promise<GithubRecommendResponse> => {
      const config = configManager.getConfig();

      if (!hasLLMKey(config) && !config.mockMode) {
        return { ok: false, error: 'No API key configured. Add one in Settings.' };
      }

      try {
        const llmClient = makeLLMClient(config);
        if (!('rawComplete' in llmClient)) {
          return { ok: false, error: 'Mock mode does not support AI recommendations.' };
        }
        const excluded = projectManager.listInstalled().filter(p => p.status === 'unsupported' ||
          p.verification?.checks.some(c => c.id.startsWith('smoke:') && c.status === 'failed')).map(p => p.projectId);
        const repos = await planRecommendations(llmClient as LLMClient | OpenAIClient, req.description, appLanguage(), excluded,
          () => assertMainFrameSender(event, getWindow()));
        return { ok: true, repos };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── workflow:fill ──────────────────────────────────────────────────────
  // LLM maps a natural-language description to form field values.
  ipcMain.handle(
    IPCChannel.WORKFLOW_FILL,
    async (_event, req: WorkflowFillRequest): Promise<WorkflowFillResponse> => {
      const config = configManager.getConfig();

      if (!hasLLMKey(config) && !config.mockMode) {
        return { ok: false, error: 'No API key configured. Add one in Settings.' };
      }

      try {
        const llmClient = makeLLMClient(config);
        if (!('rawComplete' in llmClient)) {
          return { ok: false, error: 'Mock mode does not support form fill.' };
        }
        const raw = await (llmClient as LLMClient | OpenAIClient).rawComplete(buildFormFillPrompt(req.description, req.workflow));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let parsed: any;
        try {
          const trimmed = raw.trim();
          parsed = JSON.parse(trimmed || '{}');
        } catch {
          return { ok: false, error: 'AI returned malformed JSON for form fill. Please try again.' };
        }
        return { ok: true, values: parsed as Record<string, unknown> };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );
}
