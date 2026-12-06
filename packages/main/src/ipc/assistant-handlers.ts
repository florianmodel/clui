import { dialog, ipcMain, shell, type BrowserWindow } from 'electron';
import { IPCChannel, type AssistantBuildResponse, type AssistantDoResponse, type AssistantPlanResponse, type AssistantTurnResponse, type Creation, type CreationViewBounds } from '@gui-bridge/shared';
import { CreationStore, prepareCreationPage } from '../creations/CreationStore.js';
import { creationTitle } from '../creations/CreationTitle.js';
import { renderAnswerPage } from '../creations/AnswerPage.js';
import { CreationView } from '../creations/CreationView.js';
import { getCreationsDir } from '../paths.js';
import { VoiceAssistant, parseTurnRequest, readTaskFiles, taskFileExtensions, MAX_TASK_FILES } from '../assistant/index.js';
import { resolveOpenRouterModel } from '../analyzer/OpenAIClient.js';
import { configManager } from '../config/ConfigManager.js';
import { appLanguage } from '../language.js';
import { assertMainFrameSender } from './security.js';

/**
 * Voice assistant IPC. The OpenRouter key and the conversation history never
 * leave the main process; the renderer sends microphone audio and receives
 * the reply as text plus speech.
 */
export function registerAssistantHandlers(getWindow: () => BrowserWindow | null): void {
  let assistant: VoiceAssistant | null = null;
  let assistantKey = '';

  /** Rebuilt when the key or model changes in Settings. */
  const current = (): VoiceAssistant | null => {
    const config = configManager.getConfig();
    if (!config.openrouterApiKey) return null;
    const identity = `${config.openrouterApiKey}\n${resolveOpenRouterModel(config.openrouterModel)}`;
    if (!assistant || identity !== assistantKey) {
      assistant = new VoiceAssistant({
        apiKey: config.openrouterApiKey,
        chatModel: resolveOpenRouterModel(config.openrouterModel),
        language: appLanguage,
      });
      assistantKey = identity;
    }
    return assistant;
  };

  ipcMain.handle(IPCChannel.ASSISTANT_TURN, async (event, request: unknown): Promise<AssistantTurnResponse> => {
    try {
      assertMainFrameSender(event, getWindow());
      const input = parseTurnRequest(request);
      const active = current();
      if (!active) {
        return { ok: false, needsKey: true, error: 'Voice needs an OpenRouter key. Add one in Settings.' };
      }
      return await active.turn(input);
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : 'Something went wrong. Please try again.' };
    }
  });

  ipcMain.handle(IPCChannel.ASSISTANT_PLAN, async (event, request: unknown): Promise<AssistantPlanResponse> => {
    assertMainFrameSender(event, getWindow());
    const sessionId = (request as { sessionId?: unknown } | null)?.sessionId;
    if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/.test(sessionId) || !assistant) return {};
    try {
      return await assistant.plan(sessionId);
    } catch {
      return {};
    }
  });

  const creations = new CreationStore(getCreationsDir());
  let building = false;

  // Makes the page for a "build" plan the person was shown and pressed "Go ahead" on.
  ipcMain.handle(IPCChannel.ASSISTANT_BUILD, async (event, request: unknown): Promise<AssistantBuildResponse> => {
    assertMainFrameSender(event, getWindow());
    const sessionId = (request as { sessionId?: unknown } | null)?.sessionId;
    if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/.test(sessionId) || !assistant) {
      return { ok: false, error: 'That conversation has ended. Start a new one.' };
    }
    if (building) return { ok: false, error: 'I am still making the last thing you asked for.' };
    building = true;
    try {
      const made = await assistant.build(sessionId);
      // The window may have gone or navigated while the page was being written.
      assertMainFrameSender(event, getWindow());
      const page = prepareCreationPage(made.raw);
      const creation = creations.save({ title: creationTitle(page, made.title), page });
      return { ok: true, creation };
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : 'Something went wrong. Please try again.' };
    } finally {
      building = false;
    }
  });

  // Carries out an "assistant" plan the person was shown and pressed "Go ahead"
  // on. Files come only from CLUI's own open dialog, and the answer is kept as
  // a page CLUI writes itself (escaped text, same lock-down as made pages).
  ipcMain.handle(IPCChannel.ASSISTANT_DO, async (event, request: unknown): Promise<AssistantDoResponse> => {
    assertMainFrameSender(event, getWindow());
    const sessionId = (request as { sessionId?: unknown } | null)?.sessionId;
    if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/.test(sessionId) || !assistant) {
      return { ok: false, error: 'That conversation has ended. Start a new one.' };
    }
    if (building) return { ok: false, error: 'I am still working on the last thing you asked for.' };
    building = true;
    try {
      const active = assistant;
      const plan = await active.taskPlan(sessionId);
      let paths: string[] = [];
      if (plan.needsFiles) {
        const win = getWindow();
        assertMainFrameSender(event, win);
        const picked = await dialog.showOpenDialog(win!, {
          title: 'Choose the files for this',
          message: 'CLUI will read the files you choose and send them to your AI service (OpenRouter) to do this.',
          buttonLabel: 'Use these',
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: 'Documents, PDFs and pictures', extensions: taskFileExtensions() }],
        });
        if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true };
        if (picked.filePaths.length > MAX_TASK_FILES) return { ok: false, error: `Please choose at most ${MAX_TASK_FILES} files.` };
        paths = picked.filePaths;
      }
      const files = await readTaskFiles(paths);
      const done = await active.carryOut(sessionId, files);
      // The window may have gone or navigated while the answer was written.
      assertMainFrameSender(event, getWindow());
      const page = prepareCreationPage(renderAnswerPage(done.title, done.answer, files.map((file) => file.name)));
      const creation = creations.save({ title: done.title, page });
      return { ok: true, creation, answer: done.answer };
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : 'Something went wrong. Please try again.' };
    } finally {
      building = false;
    }
  });

  ipcMain.handle(IPCChannel.CREATIONS_LIST, (event): Creation[] => {
    assertMainFrameSender(event, getWindow());
    return creations.list();
  });

  /** Runs an action on one creation; the path is always derived here from a checked id. */
  const onCreation = (channel: IPCChannel, action: (id: unknown) => Promise<void>): void => {
    ipcMain.handle(channel, async (event, request: unknown): Promise<{ ok: boolean; error?: string }> => {
      try {
        assertMainFrameSender(event, getWindow());
        await action((request as { id?: unknown } | null)?.id);
        return { ok: true };
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : 'That did not work.' };
      }
    });
  };
  onCreation(IPCChannel.CREATIONS_OPEN, async (id) => {
    const problem = await shell.openPath(creations.pageFor(id));
    if (problem) throw new Error('It could not be opened.');
  });
  onCreation(IPCChannel.CREATIONS_SHOW, async (id) => { shell.showItemInFolder(creations.pageFor(id)); });
  onCreation(IPCChannel.CREATIONS_REMOVE, async (id) => {
    const dir = creations.dirFor(id);
    view.detach(String(id));
    await shell.trashItem(dir);
  });

  // Made pages shown inside the window: the path is derived here from a checked id.
  const view = new CreationView(getWindow);
  ipcMain.handle(IPCChannel.CREATIONS_ATTACH, async (event, request: unknown): Promise<{ ok: boolean; error?: string }> => {
    try {
      assertMainFrameSender(event, getWindow());
      const req = request as { id?: unknown; bounds?: unknown } | null;
      const page = creations.pageFor(req?.id);
      await view.attach(String(req!.id), page, req!.bounds as CreationViewBounds);
      return { ok: true };
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : 'The page could not be shown.' };
    }
  });
  ipcMain.handle(IPCChannel.CREATIONS_BOUNDS, (event, request: unknown): { ok: boolean } => {
    assertMainFrameSender(event, getWindow());
    const req = request as { id?: unknown; bounds?: unknown } | null;
    if (typeof req?.id !== 'string') return { ok: false };
    return { ok: view.setBounds(req.id, req.bounds as CreationViewBounds) };
  });
  ipcMain.handle(IPCChannel.CREATIONS_DETACH, (event, request: unknown): void => {
    assertMainFrameSender(event, getWindow());
    const id = (request as { id?: unknown } | null)?.id;
    if (typeof id === 'string') view.detach(id);
  });

  ipcMain.handle(IPCChannel.CREATIONS_RENAME, (event, request: unknown): { ok: boolean; error?: string; creation?: Creation } => {
    try {
      assertMainFrameSender(event, getWindow());
      const req = request as { id?: unknown; title?: unknown } | null;
      return { ok: true, creation: creations.rename(req?.id, req?.title) };
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : 'That did not work.' };
    }
  });

  ipcMain.handle(IPCChannel.ASSISTANT_END, (event, request: unknown): void => {
    assertMainFrameSender(event, getWindow());
    const sessionId = (request as { sessionId?: unknown } | null)?.sessionId;
    if (typeof sessionId === 'string') assistant?.end(sessionId);
  });
}
