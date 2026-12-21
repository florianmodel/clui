/** Per-project serialization and the cancel handles of queued operations. */
export class ProjectLocks {
  /** Serializes install/update/remove per project id. */
  private projectLocks = new Map<string, Promise<unknown>>();
  readonly generationControllers = new Map<string, Set<AbortController>>();

  constructor(private readonly getProjectDir: (projectId: string) => string) {}

  async withCancelableProjectOperation<T>(projectId: string, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const controllers = this.generationControllers.get(projectId) ?? new Set<AbortController>();
    controllers.add(controller);
    this.generationControllers.set(projectId, controllers);
    try {
      return await this.withProjectLock(projectId, () => {
        controller.signal.throwIfAborted();
        return operation(controller.signal);
      });
    } finally {
      controllers.delete(controller);
      if (!controllers.size) this.generationControllers.delete(projectId);
    }
  }

  /**
   * Run an operation while holding the per-project lock. Operations for the
   * same project are serialized, so a concurrent install cannot corrupt a
   * clone mid-flight and remove/update cannot race an active install.
   */
  async withProjectLock<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    const projectDir = this.getProjectDir(projectId);
    const previous = this.projectLocks.get(projectDir) ?? Promise.resolve();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const current = previous.catch(() => {}).then(() => held);
    this.projectLocks.set(projectDir, current);
    await previous.catch(() => {});
    try {
      return await operation();
    } finally {
      release();
      void current.catch(() => {}).then(() => {
        if (this.projectLocks.get(projectDir) === current) this.projectLocks.delete(projectDir);
      });
    }
  }

  /** Hold the project stable while a schema run resolves and executes. */
  async withProjectLease<T>(projectId: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (!signal) return this.withProjectLock(projectId, operation);
    // A canceled waiter can leave immediately. Its queued turn still releases
    // in order, and cannot start executing after the previous owner exits.
    const queued = this.withProjectLock(projectId, async () => {
      signal.throwIfAborted();
      signal.removeEventListener('abort', onAbort);
      return operation();
    });
    let onAbort: () => void;
    const canceled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try { return await Promise.race([queued, canceled]); }
    finally { signal.removeEventListener('abort', onAbort!); }
  }
}
