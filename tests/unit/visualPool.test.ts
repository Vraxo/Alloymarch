import { describe, expect, it, vi } from "vitest";
import { VisualPool } from "../../src/engine/visualPool";

/**
 * The pool the renderer keeps its per-id visuals in.
 *
 * What is under test is the *lifecycle*, which is where six hand-written copies of
 * the same loop each had room to be wrong: an entry dropped from the map but never
 * released, an entry released twice, or a sweep that mutates the map while iterating
 * it and silently skips the entry after the one it deleted.
 */

interface Fake {
  id: number;
  mounted: boolean;
}

function makePool() {
  const released: number[] = [];
  const pool = new VisualPool<Fake>({
    release: (entry, id) => {
      released.push(id);
      entry.mounted = false;
    }
  });
  return { pool, released };
}

describe("acquire", () => {
  it("builds once per id and reuses the entry after that", () => {
    const { pool } = makePool();
    const create = vi.fn((id: number) => ({ id, mounted: true }));
    const first = pool.acquire(7, () => create(7));
    const second = pool.acquire(7, () => create(7));
    expect(create).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(pool.size).toBe(1);
  });

  it("stores nothing when the factory declines", () => {
    const { pool, released } = makePool();
    expect(pool.acquire(1, () => null)).toBeNull();
    expect(pool.has(1)).toBe(false);
    expect(pool.size).toBe(0);
    // A declined id must not look "live" to the sweep either.
    expect(pool.sweep()).toBe(0);
    expect(released).toEqual([]);
  });

  it("keeps an entry alive for as long as its id keeps arriving", () => {
    const { pool, released } = makePool();
    pool.acquire(3, () => ({ id: 3, mounted: true }));
    expect(pool.sweep()).toBe(0); // seen this frame: kept
    expect(pool.size).toBe(1);
    pool.acquire(3, () => ({ id: 3, mounted: true }));
    expect(pool.sweep()).toBe(0);
    // The id stops appearing: the next sweep is what releases it, not this one.
    expect(pool.sweep()).toBe(1);
    expect(released).toEqual([3]);
    expect(pool.size).toBe(0);
  });
});

/*
 * A frame is: acquire whatever the snapshot still has, then sweep. `sweep` ends the
 * frame — it releases everything that was not acquired during it and clears the
 * marks, so the next frame starts from nothing seen. Every test below is written in
 * frames, because that is the only way the pool is used.
 */

describe("sweep", () => {
  it("releases exactly the ids that were not seen this frame", () => {
    const { pool, released } = makePool();
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    pool.acquire(2, () => ({ id: 2, mounted: true }));
    pool.acquire(3, () => ({ id: 3, mounted: true }));
    pool.sweep();
    // Next frame: 2 has left the snapshot.
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    pool.acquire(3, () => ({ id: 3, mounted: true }));
    expect(pool.sweep()).toBe(1);
    expect(released).toEqual([2]);
    expect(pool.ids()).toEqual([1, 3]);
  });

  it("ends the frame, so an entry must be seen again to survive the next sweep", () => {
    const { pool, released } = makePool();
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    expect(pool.sweep()).toBe(0);
    // Nothing acquired in the second frame.
    expect(pool.sweep()).toBe(1);
    expect(released).toEqual([1]);
    expect(pool.size).toBe(0);
  });

  it("releases entries created long ago just as readily as recent ones", () => {
    const { pool, released } = makePool();
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    pool.acquire(2, () => ({ id: 2, mounted: true }));
    pool.sweep();
    expect(pool.sweep()).toBe(2);
    expect(released).toEqual([1, 2]);
  });

  it("honours an extra drop reason for an entry that was seen", () => {
    const { pool, released } = makePool();
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    pool.acquire(2, () => ({ id: 2, mounted: true }));
    pool.sweep();
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    // Effect visuals can still be in the snapshot with their ttl already spent,
    // which is a second reason to release them besides the id going away.
    expect(pool.sweep((entry) => entry.id === 1)).toBe(2);
    expect(released).toEqual([1, 2]);
  });

  it("does not skip entries when a release callback re-enters the pool", () => {
    // A cascade — releasing an entity also releasing its ring — is the realistic
    // shape, and a naive `for (…of map) map.delete()` iteration drops entries.
    const released: string[] = [];
    const rings = new VisualPool<{ id: number }>({
      release: (entry) => released.push(`ring:${entry.id}`)
    });
    const pool = new VisualPool<Fake>({
      release: (_entry, id) => {
        released.push(`entity:${id}`);
        rings.release(id);
      }
    });
    for (const id of [1, 2, 3]) {
      pool.acquire(id, () => ({ id, mounted: true }));
      rings.set(id, { id });
    }
    pool.sweep(); // frame one: everything was just created
    // Frame two: only id 3 is still in the snapshot.
    pool.acquire(3, () => ({ id: 3, mounted: true }));
    expect(pool.sweep()).toBe(2);
    expect(released).toEqual(["entity:1", "ring:1", "entity:2", "ring:2"]);
    expect(pool.size).toBe(1);
    expect(rings.size).toBe(1);
  });
});

describe("release", () => {
  it("frees one entry once and reports whether it was there", () => {
    const { pool, released } = makePool();
    pool.acquire(4, () => ({ id: 4, mounted: true }));
    expect(pool.release(4)).toBe(true);
    expect(released).toEqual([4]);
    // The second call must not double-dispose; releasing twice is how a
    // three.js material ends up freed while a mesh still references it.
    expect(pool.release(4)).toBe(false);
    expect(released).toEqual([4]);
  });

  it("keeps a released id releasable by a later frame", () => {
    const { pool } = makePool();
    pool.acquire(4, () => ({ id: 4, mounted: true }));
    pool.release(4);
    expect(pool.acquire(4, () => ({ id: 4, mounted: false }))).toEqual({ id: 4, mounted: false });
  });
});

describe("set", () => {
  it("replaces an entry without orphaning the one it displaces", () => {
    const { pool, released } = makePool();
    pool.set(1, { id: 1, mounted: true });
    pool.set(1, { id: 1, mounted: true });
    expect(released).toEqual([1]);
    expect(pool.size).toBe(1);
  });
});

describe("clear", () => {
  it("releases everything and empties the pool", () => {
    const { pool, released } = makePool();
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    pool.acquire(2, () => ({ id: 2, mounted: true }));
    pool.clear();
    expect(released).toEqual([1, 2]);
    expect(pool.size).toBe(0);
    expect(pool.ids()).toEqual([]);
    // Idempotent: a teardown that runs twice must not release twice.
    pool.clear();
    expect(released).toEqual([1, 2]);
  });

  it("leaves the pool readable inside a release callback as already detached", () => {
    const seen: boolean[] = [];
    const pool = new VisualPool<Fake>({
      release: (_entry, id) => seen.push(pool.has(id))
    });
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    pool.clear();
    // So a re-entrant release cannot find the entry again and free it twice.
    expect(seen).toEqual([false]);
  });
});

describe("touch", () => {
  it("marks only ids the pool actually holds", () => {
    const { pool, released } = makePool();
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    pool.sweep();
    pool.touch(99); // not held: cannot be kept alive by marking it
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    expect(pool.sweep()).toBe(0);
    expect(released).toEqual([]);
  });

  it("touchAll marks a batch, which is how a selection-driven pool keeps its rings", () => {
    const { pool, released } = makePool();
    pool.acquire(1, () => ({ id: 1, mounted: true }));
    pool.acquire(2, () => ({ id: 2, mounted: true }));
    pool.sweep();
    // A selection-driven pool: ids come from a set, not from iterating a snapshot.
    pool.touchAll([2]);
    expect(pool.sweep()).toBe(1);
    expect(released).toEqual([1]);
  });
});
