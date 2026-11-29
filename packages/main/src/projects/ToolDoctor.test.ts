import { describe, expect, it, vi } from 'vitest';
import { ToolDoctor, type ProbeResult } from './ToolDoctor.js';

type Meta = { id: string };
const meta: Meta = { id: 'p1' };

function setup(probes: ProbeResult[], reinstall: () => Promise<void> = async () => {}) {
  let clock = 0;
  const probe = vi.fn(async () => probes.shift() ?? ({ status: 'healthy' } as ProbeResult));
  const reinstallFn = vi.fn(reinstall);
  const doctor = new ToolDoctor<Meta>({ probe, reinstall: reinstallFn, idOf: (m) => m.id, now: () => clock, healthyTtlMs: 1000 });
  return { doctor, probe, reinstall: reinstallFn, advance: (ms: number) => { clock += ms; } };
}

describe('ToolDoctor', () => {
  it('leaves a healthy tool alone', async () => {
    const { doctor, reinstall } = setup([{ status: 'healthy' }]);
    const notices: string[] = [];
    expect(await doctor.ensureHealthy(meta, 'FFmpeg', (n) => notices.push(n.state))).toEqual({ ok: true });
    expect(reinstall).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
  });

  it('repairs a broken tool, then re-checks it', async () => {
    const { doctor, reinstall, probe } = setup([{ status: 'broken', reason: 'Library not loaded' }, { status: 'healthy' }]);
    const notices: Array<[string, string]> = [];
    const result = await doctor.ensureHealthy(meta, 'FFmpeg', (n) => notices.push([n.state, n.message]));
    expect(result).toEqual({ ok: true, repaired: true });
    expect(reinstall).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(notices[0]).toEqual(['repairing', 'CLUI is repairing FFmpeg…']);
    expect(notices[1][0]).toBe('repaired');
  });

  it('reports a plain error when the reinstall throws', async () => {
    const { doctor } = setup([{ status: 'broken', reason: 'x' }], async () => { throw new Error('no network'); });
    const result = await doctor.ensureHealthy(meta, 'FFmpeg');
    expect(result.ok).toBe(false);
    expect(result.error).toBe("FFmpeg stopped working and CLUI couldn't repair it. Details: no network");
  });

  it('reports failure when the tool is still broken after the reinstall', async () => {
    const { doctor } = setup([{ status: 'broken', reason: 'first' }, { status: 'broken', reason: 'still broken' }]);
    const result = await doctor.ensureHealthy(meta, 'FFmpeg');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('Details: still broken');
  });

  it('trusts a healthy result until it expires', async () => {
    const { doctor, probe, advance } = setup([{ status: 'healthy' }, { status: 'healthy' }]);
    await doctor.ensureHealthy(meta, 'T');
    await doctor.ensureHealthy(meta, 'T');
    expect(probe).toHaveBeenCalledTimes(1);
    advance(1001);
    await doctor.ensureHealthy(meta, 'T');
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('never caches a broken result', async () => {
    const { doctor, probe } = setup([{ status: 'broken', reason: 'a' }, { status: 'broken', reason: 'b' }]);
    await doctor.check(meta);
    await doctor.check(meta);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('treats a throwing probe as broken and skips non-applicable tools', async () => {
    const doctor = new ToolDoctor<Meta>({
      probe: async () => { throw new Error('boom'); },
      reinstall: async () => {},
      idOf: (m) => m.id,
    });
    expect(await doctor.check(meta)).toEqual({ status: 'broken', reason: 'boom' });
    const skipper = setup([{ status: 'skip' }]);
    expect(await skipper.doctor.ensureHealthy(meta, 'T')).toEqual({ ok: true });
    expect(skipper.reinstall).not.toHaveBeenCalled();
  });

  it('shares one repair between concurrent runs', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { doctor, reinstall } = setup([{ status: 'broken', reason: 'x' }, { status: 'broken', reason: 'x' }, { status: 'healthy' }], () => gate);
    const a = doctor.ensureHealthy(meta, 'T');
    const b = doctor.ensureHealthy(meta, 'T');
    await new Promise((r) => setTimeout(r, 0));
    release();
    expect((await a).ok && (await b).ok).toBe(true);
    expect(reinstall).toHaveBeenCalledTimes(1);
  });
});
