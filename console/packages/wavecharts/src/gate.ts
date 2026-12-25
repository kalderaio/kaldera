/**
 * "Newest wins" for view requests: at most one request in flight and one pending; a new request
 * replaces the pending one; a response older than the last one applied is dropped. Interaction never queues up
 * work the user has already moved past, and a slow response can never overwrite a newer picture.
 */
export class RequestGate<Req, Res> {
  private nextId = 1;
  private inflight: number | null = null;
  private pending: { id: number; req: Req } | null = null;
  private applied = 0;
  private disposed = false;

  constructor(
    private readonly send: (id: number, req: Req) => Promise<Res>,
    private readonly apply: (res: Res, id: number) => void,
    private readonly onError: (e: unknown) => void = () => {},
  ) {}

  /** Asks for a new picture; returns its id. */
  request(req: Req): number {
    const id = this.nextId++;
    this.pending = { id, req };
    this.pump();
    return id;
  }

  get busy(): boolean {
    return this.inflight !== null || this.pending !== null;
  }

  dispose(): void {
    this.disposed = true;
    this.pending = null;
  }

  private pump(): void {
    if (this.inflight !== null || !this.pending || this.disposed) return;
    const { id, req } = this.pending;
    this.pending = null;
    this.inflight = id;
    this.send(id, req).then(
      (res) => {
        if (!this.disposed && id > this.applied) {
          this.applied = id;
          this.apply(res, id);
        }
      },
      (e) => {
        if (!this.disposed) this.onError(e);
      },
    ).finally(() => {
      this.inflight = null;
      this.pump();
    });
  }
}
