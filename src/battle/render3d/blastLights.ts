import * as THREE from "three";

/**
 * A fixed set of explosion lights that live in the scene for the whole battle.
 *
 * three.js folds the *number* of each light type into every lit material's
 * shader (`NUM_POINT_LIGHTS`). An explosion used to carry its own `PointLight`
 * inside the effect group, so the first blast of a match added a light to the
 * scene and three.js recompiled every `MeshStandardMaterial` in the battle —
 * terrain, hulls, structures — at the exact moment two units killed each
 * other. On a phone that is the "froze for about a second" report; taking the
 * light away when the blast faded recompiled them all again.
 *
 * The pool keeps the count constant instead: the lights exist from the first
 * frame, they stay visible (three.js skips hidden lights, which changes the
 * count just the same), and they are only ever moved and dimmed. Nothing in
 * this class creates, adds, hides or removes a light after construction —
 * that is the entire point, and `tests/dom/blastLightStability.test.ts` holds
 * it there.
 */
export class BlastLightPool {
  /** Parented to the battle scene once, at construction. */
  readonly group = new THREE.Group();
  private readonly lights: THREE.PointLight[] = [];
  private next = 0;

  constructor(count = 3) {
    this.group.name = "blast-lights";
    for (let index = 0; index < count; index += 1) {
      const light = new THREE.PointLight(0xffa457, 0, 1, 2);
      light.name = `blast-light-${index}`;
      // Dark but present: intensity is the only thing a blast changes.
      light.intensity = 0;
      this.lights.push(light);
      this.group.add(light);
    }
  }

  /**
   * Hand out a light for a blast at world (x, y). The oldest light is recycled
   * when more blasts are live than the pool holds: a lost flash reads fine, a
   * shader recompile in the middle of a firefight does not.
   */
  acquire(x: number, y: number, radius: number): THREE.PointLight {
    const light = this.lights[this.next];
    this.next = (this.next + 1) % this.lights.length;
    light.position.set(x, radius * 0.4, y);
    light.distance = Math.max(1, radius * 7);
    light.decay = 2;
    light.color.setHex(0xffa457);
    light.intensity = 3.2;
    return light;
  }

  /** Dim a blast's light without touching the scene graph. */
  release(light: THREE.PointLight | null | undefined): void {
    if (!light) return;
    light.intensity = 0;
  }

  /** Turn every light off, for a scene that is being reused for a new match. */
  clear(): void {
    for (const light of this.lights) light.intensity = 0;
    this.next = 0;
  }

  /** Number of lights in the scene. Constant for the life of the pool. */
  get count(): number {
    return this.lights.length;
  }
}
