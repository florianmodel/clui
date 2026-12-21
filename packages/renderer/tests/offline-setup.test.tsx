import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { matchCatalogJob, type ProjectMeta } from '@gui-bridge/shared';
import { DiscoveryScreen } from '../src/components/SimpleMode/screens/DiscoveryScreen.js';
import { InstallingScreen } from '../src/components/SimpleMode/screens/InstallingScreen.js';
import { t } from '../src/i18n/index.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  const api = {
    config: { get: vi.fn().mockResolvedValue({ config: {}, hasApiKey: false }) },
    github: { search: vi.fn() },
    projects: { get: vi.fn().mockResolvedValue({ ok: false }), install: vi.fn(), cancelInstall: vi.fn() },
    on: { installProgress: vi.fn(() => vi.fn()) },
  };
  vi.stubGlobal('electronAPI', api);
  const props = { onBack: vi.fn(), onNeedKey: vi.fn(), onOpenProject: vi.fn(), onInstall: vi.fn(), onComplete: vi.fn() };
  return { api, props };
}

it('opens an installed recommendation offline without calling GitHub', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const { api, props } = fixture();
  const project = { projectId: 'FFmpeg--FFmpeg', status: 'ready' } as ProjectMeta;
  render(<DiscoveryScreen {...props} intent="compress video" installedProjects={[project]} />);
  fireEvent.click(await screen.findByRole('button', { name: t('setup.discovery.start') }));
  await waitFor(() => expect(props.onOpenProject).toHaveBeenCalledWith(project.projectId));
  expect(api.github.search).not.toHaveBeenCalled();
  expect(props.onInstall).not.toHaveBeenCalled();
});

it('explains why a GitHub lookup is unavailable offline', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const { api, props } = fixture();
  render(<DiscoveryScreen {...props} intent="https://github.com/example/repo" installedProjects={[]} />);
  expect(await screen.findByText(t('setup.discovery.errorOffline'))).toBeTruthy();
  expect(api.github.search).not.toHaveBeenCalled();
});

it('does not start an install after canceling the initial check', async () => {
  const { api, props } = fixture();
  let resolve!: (value: unknown) => void;
  api.projects.get.mockReturnValue(new Promise((done) => { resolve = done; }));
  render(<InstallingScreen {...props} owner="a" repo="b" projectName="b" />);
  fireEvent.click(screen.getByRole('button', { name: t('common.cancel') }));
  await act(async () => resolve({ ok: false }));
  expect(props.onBack).toHaveBeenCalledOnce();
  expect(api.projects.install).not.toHaveBeenCalled();
  expect(api.projects.cancelInstall).not.toHaveBeenCalled();
});

it('retries a failed install exactly once', async () => {
  const { api, props } = fixture();
  api.projects.install.mockResolvedValueOnce({ ok: false, error: 'network' }).mockResolvedValue({ ok: true });
  render(<InstallingScreen {...props} owner="a" repo="b" projectName="b" />);
  fireEvent.click(await screen.findByRole('button', { name: t('common.tryAgain') }));
  await waitFor(() => expect(api.projects.install).toHaveBeenCalledTimes(2));
});

it('waits for explicit alternative search and never reoffers an excluded tool', async () => {
  const { api, props } = fixture();
  const recommend = vi.fn().mockResolvedValue({ ok: true, repos: [
    { owner: 'Example', repo: 'Failed' }, { owner: 'New', repo: 'Other' },
  ] });
  Object.assign(api.github, { recommend });
  render(<DiscoveryScreen {...props} intent="Convert ABC to DEF" exclude={['example--failed']} installedProjects={[]} />);
  expect(recommend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: t('jobs.task.searchAI') }));
  await screen.findByText(t('jobs.task.candidate', { tool: 'Other' }));
  expect(recommend).toHaveBeenCalledWith({ description: 'Convert ABC to DEF' });
  expect(screen.queryByText(/Failed/)).toBeNull();
});

it('lets a connected user check alternatives before installing a catalog guess', async () => {
  const { api, props } = fixture();
  api.config.get.mockResolvedValue({ config: {}, hasApiKey: true });
  const recommend = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({
    ok: true, repos: [{ owner: 'FFmpeg', repo: 'FFmpeg' }, { owner: 'Example', repo: 'Other' }],
  });
  Object.assign(api.github, { recommend });
  render(<DiscoveryScreen {...props} intent="compress video" installedProjects={[]} />);
  const button = await screen.findByRole('button', { name: t('jobs.task.searchAI') });
  expect(recommend).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('button', { name: t('common.tryAgain') }));
  await screen.findByText(t('jobs.task.candidate', { tool: 'Other' }));
  expect(recommend).toHaveBeenCalledWith({ description: 'compress video' });
  expect(props.onInstall).not.toHaveBeenCalled();
});

it('starts an approved voice search once, hiding internal search terms and requiring setup consent', async () => {
  const { api, props } = fixture();
  const recommend = vi.fn().mockResolvedValue({ ok: true, repos: [{ owner: 'Example', repo: 'Other' }] });
  const confirm = vi.fn().mockResolvedValue({ confirmed: false });
  Object.assign(api.github, { recommend });
  Object.assign(api, { dialog: { confirm } });
  render(<DiscoveryScreen {...props} intent="convert ABC to DEF" goal="Dokument umwandeln" immediate installedProjects={[]} />);
  expect(screen.queryByText(/convert ABC/i)).toBeNull();
  await screen.findByText('Example/Other');
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: t('common.cancel') }));
  expect(recommend).toHaveBeenCalledOnce();
  expect(screen.queryByText(/convert ABC/i)).toBeNull();
  expect(props.onInstall).not.toHaveBeenCalled();
});

it('does not need a second click to search again after an incompatible tool', async () => {
  const { api, props } = fixture();
  const recommend = vi.fn().mockResolvedValue({ ok: true, repos: [
    { owner: 'Example', repo: 'Failed' }, { owner: 'New', repo: 'Other' },
  ] });
  Object.assign(api.github, { recommend });
  Object.assign(api, { dialog: { confirm: vi.fn().mockResolvedValue({ confirmed: true }) } });
  render(<DiscoveryScreen {...props} intent="convert ABC to DEF" immediate exclude={['example--failed']} installedProjects={[]} />);
  await screen.findByText('New/Other');
  expect(props.onInstall).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: t('setup.discovery.confirmLabel') }));
  await waitFor(() => expect(props.onInstall).toHaveBeenCalledOnce());
  expect(props.onInstall.mock.calls[0].slice(0, 2)).toEqual(['New', 'Other']);
  expect(recommend).toHaveBeenCalledOnce();
});

it('uses the exact German conversion task with the installed tool instead of opening the first job', async () => {
  const { api, props } = fixture();
  api.config.get.mockResolvedValue({ config: {}, hasApiKey: true });
  const description = 'finde einen open source stack mit dem ich 50i videos zu 50p konvertieren kann';
  const projectId = 'FFmpeg--FFmpeg';
  const currentSchema = { workflows: [{ id: 'instagram-video' }] };
  const addWorkflow = vi.fn().mockResolvedValue({ ok: true, workflowId: 'deinterlace' });
  Object.assign(api.projects, { get: vi.fn().mockResolvedValue({ ok: true, schema: currentSchema }), addWorkflow });
  render(<DiscoveryScreen {...props} intent={description} installedProjects={[{ projectId, status: 'ready' } as ProjectMeta]} />);
  fireEvent.click(await screen.findByRole('button', { name: t('setup.discovery.plan') }));
  await waitFor(() => expect(props.onOpenProject).toHaveBeenCalledWith(projectId, 'deinterlace'));
  expect(addWorkflow).toHaveBeenCalledWith({ projectId, description, currentSchema });
  expect(props.onInstall).not.toHaveBeenCalled();
});

it('waits for Docker to become reachable before resuming the install', async () => {
  const { api, props } = fixture();
  const open = vi.fn().mockResolvedValue(undefined);
  const checkHealth = vi.fn().mockResolvedValue({ ok: true });
  Object.assign(api, { files: { open }, docker: { checkHealth } });
  api.projects.install.mockResolvedValueOnce({ ok: false, error: 'Installation failed: Docker is unavailable.' });
  render(<InstallingScreen {...props} owner="a" repo="b" projectName="b" />);
  fireEvent.click(await screen.findByRole('button', { name: t('shell.settings.dockerStart') }));
  await waitFor(() => expect(api.projects.install).toHaveBeenCalledTimes(2));
  expect(open).toHaveBeenCalledWith('/Applications/Docker.app');
  expect(checkHealth).toHaveBeenCalledOnce();
});

it('offers an exact catalog job offline and opens the matching saved job case-insensitively', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const { api, props } = fixture();
  const projectId = 'ImageMagick--ImageMagick';
  const get = vi.fn().mockResolvedValue({ ok: true, schema: { workflows: [matchCatalogJob('convert png to jpg')!.workflow] } });
  const addWorkflow = vi.fn();
  const recommend = vi.fn();
  Object.assign(api.projects, { get, addWorkflow });
  Object.assign(api.github, { recommend });
  render(<DiscoveryScreen {...props} intent="convert png to jpg" installedProjects={[{ projectId, status: 'ready' } as ProjectMeta]} />);
  fireEvent.click(await screen.findByRole('button', { name: t('setup.discovery.start') }));
  await waitFor(() => expect(props.onOpenProject).toHaveBeenCalledWith(projectId, 'png_jpg'));
  expect(addWorkflow).not.toHaveBeenCalled();
  expect(recommend).not.toHaveBeenCalled();
  expect(api.github.search).not.toHaveBeenCalled();
});

it('adds a missing catalog job to an older installed project without AI', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const { api, props } = fixture();
  const projectId = 'ImageMagick--ImageMagick';
  const currentSchema = { workflows: [{ id: 'jpg_png' }] };
  const addWorkflow = vi.fn().mockResolvedValue({ ok: true, workflowId: 'png_jpg' });
  Object.assign(api.projects, { get: vi.fn().mockResolvedValue({ ok: true, schema: currentSchema }), addWorkflow });
  render(<DiscoveryScreen {...props} intent="convert png to jpg" installedProjects={[{ projectId, status: 'ready' } as ProjectMeta]} />);
  fireEvent.click(await screen.findByRole('button', { name: t('setup.discovery.start') }));
  await waitFor(() => expect(props.onOpenProject).toHaveBeenCalledWith(projectId, 'png_jpg'));
  expect(addWorkflow).toHaveBeenCalledWith({ projectId, description: 'convert png to jpg', currentSchema });
});

it('routes a no-schema catalog project through install with the task', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const { api, props } = fixture();
  render(<DiscoveryScreen {...props} intent="convert png to jpg" installedProjects={[{
    projectId: 'imagemagick--imagemagick', status: 'no-schema',
  } as ProjectMeta]} />);
  fireEvent.click(await screen.findByRole('button', { name: t('setup.discovery.setItUp') }));
  expect(props.onInstall).toHaveBeenCalledOnce();
  expect(props.onInstall.mock.calls[0][4]).toBe('convert png to jpg');
  expect(props.onOpenProject).not.toHaveBeenCalled();
  const generateUi = vi.fn();
  Object.assign(api.projects, {
    get: vi.fn().mockResolvedValue({ ok: true, meta: { status: 'no-schema' } }),
    generateUi,
    install: vi.fn().mockResolvedValue({ ok: true }),
  });
  render(<InstallingScreen {...props} owner="imagemagick" repo="imagemagick" projectName="ImageMagick" intent="convert png to jpg" />);
  await waitFor(() => expect(api.projects.install).toHaveBeenCalledOnce());
  expect(generateUi).not.toHaveBeenCalled();
});

it('does not open a catalog id whose saved command differs', async () => {
  const { api, props } = fixture();
  const workflow = matchCatalogJob('convert png to jpg')!.workflow;
  const conflicting = { ...workflow, execute: { ...workflow.execute, args: ['unexpected'] } };
  const currentSchema = { workflows: [conflicting] };
  const addWorkflow = vi.fn().mockResolvedValue({ ok: false, error: 'Conflicting job id' });
  Object.assign(api.projects, { get: vi.fn().mockResolvedValue({ ok: true, schema: currentSchema }), addWorkflow });
  render(<DiscoveryScreen {...props} intent="convert png to jpg" installedProjects={[{
    projectId: 'imagemagick--imagemagick', status: 'ready',
  } as ProjectMeta]} />);
  fireEvent.click(await screen.findByRole('button', { name: t('setup.discovery.start') }));
  await screen.findByRole('alert');
  expect(addWorkflow).toHaveBeenCalledWith(expect.objectContaining({ currentSchema }));
  expect(props.onOpenProject).not.toHaveBeenCalled();
});

it('does not show ready for a completed install without a schema', async () => {
  const { api, props } = fixture();
  api.projects.get.mockResolvedValue({ ok: true, meta: { status: 'no-schema' } });
  api.projects.install.mockResolvedValue({ ok: true, meta: { status: 'no-schema' } });
  render(<InstallingScreen {...props} owner="imagemagick" repo="imagemagick" projectName="ImageMagick" intent="convert png to jpg" />);
  await waitFor(() => expect(props.onComplete).toHaveBeenCalledOnce());
  expect(screen.queryByRole('heading', { name: t('setup.install.ready') })).toBeNull();
});

it('finishes from the install response without a progress event and ignores duplicate completion', async () => {
  vi.useFakeTimers();
  try {
    const { api, props } = fixture();
    let progress!: (event: unknown) => void;
    api.on.installProgress.mockImplementation((cb: () => void) => { progress = cb; return () => {}; });
    api.projects.get.mockResolvedValue({ ok: true, meta: { status: 'ready' }, schema: { workflows: [] } });
    api.projects.install.mockResolvedValue({ ok: true });
    render(<InstallingScreen {...props} owner="a" repo="b" projectName="b" />);
    await act(async () => {});
    act(() => progress({ projectId: 'a--b', stage: 'complete', message: 'Done' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(props.onComplete).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it('waits for the install result when an early completion event arrives', async () => {
  vi.useFakeTimers();
  try {
    const { api, props } = fixture();
    let progress!: (event: unknown) => void;
    let finish!: (value: unknown) => void;
    api.on.installProgress.mockImplementation((cb: () => void) => { progress = cb; return () => {}; });
    api.projects.get.mockResolvedValue({ ok: true, meta: { status: 'ready' }, schema: { workflows: [] } });
    api.projects.install.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<InstallingScreen {...props} owner="a" repo="b" projectName="b" />);
    await act(async () => {});
    act(() => progress({ projectId: 'a--b', stage: 'complete', message: 'Done' }));
    expect(props.onComplete).not.toHaveBeenCalled();
    await act(async () => { finish({ ok: true }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(props.onComplete).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it('recovers from a missing install response using a verified completion event', async () => {
  vi.useFakeTimers();
  try {
    const { api, props } = fixture();
    let progress!: (event: unknown) => void;
    api.on.installProgress.mockImplementation((cb: () => void) => { progress = cb; return () => {}; });
    api.projects.get.mockResolvedValue({ ok: true, meta: { status: 'ready' }, schema: { workflows: [] } });
    api.projects.install.mockReturnValue(new Promise(() => {}));
    render(<InstallingScreen {...props} owner="a" repo="b" projectName="b" />);
    await act(async () => {});
    act(() => progress({ projectId: 'a--b', stage: 'complete', message: 'Done' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(props.onComplete).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
