/**
 * Keyed pool of per-frame visuals.
 *
 * The renderer keeps one entry per simulation id — an entity's model, a
 * projectile's mesh, a blast, a wreck, a selection ring, a range circle. Six
 * places did that with six hand-written copies of the same four steps:
 *
 * ```
 * const alive = new Set<number>();
 * for (const item of items) {
 *   alive.add(item.id);
 *   let visual = map.get(item.id);
 *   if (!visual) { visual = build(); map.set(item.id, visual); layer.add(visual); }
 *   …update…
 * }
 * for (const [id, visual] of map) { if (alive.has(id)) continue; unhook; dispose; map.delete(id); }
 * ```
 *
 * Every copy is a chance to get the release half subtly wrong, and the release
 * half is where the damage hides: an entry that is deleted without being disposed
 * leaks GPU memory for the rest of the session, and one that *is* disposed while
 * still in the layer leaves a mesh that only a later `clear()` frees. Two of the
 * six had exactly that asymmetry — `rebind()` and `dispose()` were separate 35-line
 * blocks that had already drifted apart in what they freed.
 *
 * So the pool owns the bookkeeping and the host supplies one `release` callback,
 * used for *every* path: a death mid-frame, a sweep at the end of a frame, a new
 * match, and teardown. There is then only one definition of what freeing an entry
 * means, and it cannot disagree with itself.
 *
 * The pool is deliberately ignorant of Three.js and of the DOM: it deals in ids,
 * entries and callbacks, which is what keeps it testable without a GL context and
 * usable by the HUD's canvas overlays as easily as by the scene.
 */

export interface VisualPoolOptions<T> {
  /**
   * Free one entry and unlink it from wherever it was mounted. Called for a
   * single release, a sweep, `clear()`, and teardown — always the same work.
   *
   * Must be idempotent per entry: the pool guarantees it runs at most once per
   * entry it holds, so a callback that also runs from another path (say a ring
   * released when its entity dies) should not double-dispose.
   */
  release: (entry: T, id: number) => void;
}

export class VisualPool<T> {
  private readonly held = new Map<number, T>();
  /** Ids seen during the current frame. Sweeping releases everything else. */
  private readonly live = new Set<number>();
  private readonly releaseEntry: (entry: T, id: number) => void;

  constructor(options: VisualPoolOptions<T>) {
    this.releaseEntry = options.release;
  }

  get size(): number {
    return this.held.size;
  }

  has(id: number): boolean {
    return this.held.has(id);
  }

  /** Look up without marking the entry as seen this frame. */
  get(id: number): T | undefined {
    return this.held.get(id);
  }

  /** Every held entry, oldest first. */
  entries(): IterableIterator<[number, T]> {
    return this.held.entries();
  }

  values(): IterableIterator<T> {
    return this.held.values();
  }

  /** Ids currently held, oldest first. A snapshot, so releasing while iterating is safe. */
  ids(): number[] {
    return [...this.held.keys()];
  }

  /**
   * Fetch the entry for `id`, or build it.
   *
   * `create` owns mounting its own object (adding to a layer, registering with a
   * subsystem) and may return `null` to decline — an unsupported effect kind, for
   * instance — in which case nothing is stored and the id is not marked live.
   */
  acquire(id: number, create: () => T | null | undefined): T | null {
    const existing = this.held.get(id);
    if (existing !== undefined) {
      this.live.add(id);
      return existing;
    }
    const created = create();
    if (created === null || created === undefined) return null;
    this.held.set(id, created);
    this.live.add(id);
    return created;
  }

  /** Store an entry the caller already built, marking it live. */
  set(id: number, entry: T): void {
    // Replace an existing entry rather than orphaning it: the caller taking over
    // the release of the old one is the case this pool exists to prevent.
    this.release(id);
    this.held.set(id, entry);
    this.live.add(id);
  }

  /** Mark an existing entry as seen this frame without building anything. */
  touch(id: number): void {
    if (this.held.has(id)) this.live.add(id);
  }

  /**
   * Mark every listed id as seen this frame. For pools driven by a set rather
   * than by iteration — the selection rings follow the HUD's selection.
   */
  touchAll(ids: Iterable<number>): void {
    for (const id of ids) this.touch(id);
  }

  /**
   * Release one id immediately. Returns whether an entry was there.
   *
   * Used for cascades: when an entity visual is released its selection ring and
   * range circle go with it, and cannot wait for the next sweep.
   */
  release(id: number): boolean {
    const entry = this.held.get(id);
    if (entry === undefined) return false;
    this.held.delete(id);
    this.live.delete(id);
    this.releaseEntry(entry, id);
    return true;
  }

  /**
   * Release everything not marked live since the last sweep, then reset the marks.
   *
   * @param dropAlso extra reason to release an entry that *was* seen this frame —
   * an effect whose time-to-live expired while still present in the snapshot, or
   * a ring whose entity has stopped being drawable.
   */
  sweep(dropAlso?: (entry: T, id: number) => boolean): number {
    let released = 0;
    // Delete first, release after: a release callback is allowed to touch this
    // pool (a cascading release), and mutating the Map during iteration would
    // skip entries.
    const doomed: [number, T][] = [];
    for (const [id, entry] of this.held) {
      const expired = dropAlso ? dropAlso(entry, id) : false;
      if (!this.live.has(id) || expired) doomed.push([id, entry]);
    }
    for (const [id, entry] of doomed) {
      this.held.delete(id);
      this.live.delete(id);
      this.releaseEntry(entry, id);
      released += 1;
    }
    this.live.clear();
    return released;
  }

  /**
   * Release everything held.
   *
   * This is the whole of what a match switch or a teardown has to do to a layer,
   * which is why `rebind()` and `dispose()` can now share it instead of each
   * spelling out which pools they remember to clear.
   */
  clear(): void {
    const held = [...this.held];
    this.held.clear();
    this.live.clear();
    for (const [id, entry] of held) {
      this.releaseEntry(entry, id);
    }
    this.live.clear();
  }
}
