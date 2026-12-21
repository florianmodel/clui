import {
  IPCChannel,
  type SchemaLoadRequest,
  type SchemaLoadResponse,
  type AnalyzerRunRequest,
  type AnalyzerRunResponse,
  type SchemaGenerateRequest,
  type SchemaGenerateResponse,
  type AnalysisProgressEvent,
  type SchemaSaveRequest,
  type SchemaSaveFixedJobRequest,
  type SchemaSaveResponse,
} from '@gui-bridge/shared';

import * as fs from 'fs';
import { Analyzer } from '../analyzer/index.js';
import { configManager } from '../config/ConfigManager.js';
import { hasLLMKey } from '../config/llm-config.js';
import { applyFixedJob } from '../projects/FixedJob.js';
import { errorLogger } from '../ErrorLogger.js';
import { docker, schemaCache, schemaValidator, cloneJson, makeLLMClient, resolveAppPath, validateSchemaWarnings, type IpcContext } from './context.js';
import { sendToWindow } from './security.js';

/** Analyzing repositories and loading, generating and saving job setups. */
export function registerSchemaHandlers(ctx: IpcContext): void {
  const { ipcMain, getWindow, scriptsDir, projectManager } = ctx;

  // ── schema:load ────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.SCHEMA_LOAD,
    async (_event, req: SchemaLoadRequest): Promise<SchemaLoadResponse> => {
      try {
        const filePath = resolveAppPath(req.filePath);
        const content = fs.readFileSync(filePath, 'utf8');
        const schema = JSON.parse(content) as NonNullable<SchemaLoadResponse['schema']>;
        schemaValidator.validateForStorage(schema);
        return { ok: true, schema };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── analyzer:run ───────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.ANALYZER_RUN,
    async (_event, req: AnalyzerRunRequest): Promise<AnalyzerRunResponse> => {
      try {
        const analyzer = new Analyzer(docker, scriptsDir);
        const repoDir = resolveAppPath(req.repoDir);
        const dump = await analyzer.analyze(repoDir, req.dockerImage);
        return { ok: true, dump };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── schema:generate ────────────────────────────────────────────────────
  // Generates a UISchema from a CapabilityDump via the LLM.
  // Sends ANALYSIS_PROGRESS push events during processing.
  ipcMain.handle(
    IPCChannel.SCHEMA_GENERATE,
    async (_event, req: SchemaGenerateRequest): Promise<SchemaGenerateResponse> => {
      const win = getWindow();

      const sendProgress = (event: AnalysisProgressEvent) => {
        sendToWindow(win, IPCChannel.ANALYSIS_PROGRESS, event);
      };

      try {
        const config = configManager.getConfig();

        if (!hasLLMKey(config) && !config.mockMode) {
          return { ok: false, error: 'No API key configured. Please add your API key in settings.' };
        }

        const llmClient = makeLLMClient(config);

        const analyzer = new Analyzer(docker, scriptsDir);

        let schema;
        let warnings: string[] = [];

        if (req.currentSchema && req.feedback) {
          // Refinement with feedback
          schema = await analyzer.refineSchema(
            req.dump.repoDir,
            req.dockerImage,
            req.currentSchema,
            llmClient,
            sendProgress,
            req.feedback,
            req.dump.stack.analyzerCommand,
          );
        } else {
          // Fresh generation
          const result = await analyzer.analyzeAndGenerate(
            req.dump.repoDir,
            req.dockerImage,
            llmClient,
            sendProgress,
            { forceRegenerate: req.forceRegenerate },
            req.dump.stack.analyzerCommand,
          );
          schema = result.schema;
          warnings = result.warnings;
        }

        if (warnings.length > 0) {
          errorLogger.logSchemaWarnings({
            dockerImage: req.dockerImage,
            warnings,
            repaired: true, // two-turn repair already attempted
          });
        }

        return { ok: true, schema, warnings: warnings.length > 0 ? warnings : undefined };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        sendProgress({ stage: 'error', message: msg });
        errorLogger.logSchemaError({ dockerImage: req.dockerImage, error: msg });
        return { ok: false, error: msg };
      }
    },
  );

  // ── schema:save ────────────────────────────────────────────────────────
  // Persists a (possibly fixed) schema to the project's cache directory.
  ipcMain.handle(
    IPCChannel.SCHEMA_SAVE,
    async (event, req: SchemaSaveRequest): Promise<SchemaSaveResponse> => {
      try {
        const warnings = validateSchemaWarnings(req.schema);
        if (warnings.length > 0) {
          return { ok: false, saved: false, error: `Schema is invalid: ${warnings.join('; ')}` };
        }
        if (schemaValidator.findDangerousWorkflowIds(cloneJson(req.schema)).length > 0) {
          return { ok: false, saved: false, error: 'This setup uses commands CLUI will not save.' };
        }
        const meta = projectManager.getMeta(req.schema.projectId);
        if (meta) {
          const stored = projectManager.getSchema(meta.projectId);
          if (!stored || stored.dockerImage !== req.schema.dockerImage) throw new Error('The saved setup changed. Reopen this project.');
          await projectManager.saveEditedSchema(meta, stored, req.schema);
          return { ok: true, saved: true };
        }
        const saved = schemaCache.saveByDockerImage(req.schema);
        return { ok: true, saved };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, saved: false, error: msg };
      }
    },
  );

  // ── schema:saveFixedJob ────────────────────────────────────────────────
  // Keeps a fix that worked: replaces one existing job's command in the
  // project's saved setup. Re-validated here; the renderer's job is not trusted.
  ipcMain.handle(
    IPCChannel.SCHEMA_SAVE_FIXED_JOB,
    async (event, req: SchemaSaveFixedJobRequest): Promise<SchemaSaveResponse> => {
      try {
        if (!req || typeof req.projectId !== 'string') return { ok: false, saved: false, error: 'Missing project.' };
        const stored = projectManager.getSchema(req.projectId);
        if (!stored) return { ok: false, saved: false, error: 'This tool has no saved setup.' };
        const result = applyFixedJob(stored, req.workflowId, req.execute, schemaValidator);
        if (!result.ok) return { ok: false, saved: false, error: result.error };
        const meta = projectManager.getMeta(req.projectId);
        if (!meta) return { ok: false, saved: false, error: 'This tool has no saved setup.' };
        await projectManager.saveEditedSchema(meta, stored, result.schema);
        return { ok: true, saved: true };
      } catch (err: unknown) {
        return { ok: false, saved: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );
}
