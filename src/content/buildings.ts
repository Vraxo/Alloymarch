import type { BuildingDefinition, BuildingKind, BuildingLevel } from "../game/types";

/**
 * Declarative building roster. Each entry describes every upgrade level, so
 * combat, income and production read the current level instead of branching on
 * a building kind.
 */

export const BUILDING_DEFINITIONS: Record<BuildingKind, BuildingDefinition> = {
  "command-center": {
    kind: "command-center",
    name: "Command Center",
    description: "Heart of the base. Generates credits, trains Builders and Scouts, and fires defensive missiles.",
    cost: 0,
    buildTime: 0,
    footprint: { w: 5, h: 5 },
    armor: "building",
    radius: 150,
    buildable: false,
    levels: [
      {
        hp: 6000,
        vision: 640,
        income: 14,
        produces: ["builder", "scout"],
        weapon: {
          damage: 42,
          damageType: "missile",
          range: 520,
          cooldown: 1.8,
          projectile: "missile",
          projectileSpeed: 520,
          targets: "both",
          splashRadius: 45,
          interceptable: true
        }
      }
    ]
  },
  extractor: {
    kind: "extractor",
    name: "Extractor",
    description: "Must be built on a resource pool. Strong income, three upgrade tiers.",
    cost: 700,
    buildTime: 12,
    footprint: { w: 1, h: 1 },
    armor: "building",
    radius: 46,
    buildable: true,
    requiresResourcePool: true,
    levels: [
      { hp: 800, vision: 400, income: 8 },
      { hp: 1000, vision: 420, income: 12, upgradeCost: 1400, upgradeTime: 22 },
      { hp: 2000, vision: 460, income: 20, upgradeCost: 4000, upgradeTime: 34 }
    ]
  },
  fabricator: {
    kind: "fabricator",
    name: "Fabricator",
    description: "Low, steady income that can be built anywhere. Expensive for what it earns.",
    cost: 1300,
    buildTime: 15,
    footprint: { w: 3, h: 3 },
    armor: "building",
    radius: 92,
    buildable: true,
    levels: [
      { hp: 500, vision: 340, income: 4 },
      { hp: 1000, vision: 360, income: 8, upgradeCost: 2400, upgradeTime: 30 },
      { hp: 2200, vision: 380, income: 15, upgradeCost: 4800, upgradeTime: 45 }
    ]
  },
  "land-factory": {
    kind: "land-factory",
    name: "Land Factory",
    description: "Builds ground forces. Upgrade to Tier 2 for heavy tanks, laser tanks and engineers.",
    cost: 1400,
    buildTime: 18,
    // Narrow 1x2 pad: the hall is long, not a city block. Units exit from the
    // long side, so a factory can be packed into a base lane.
    footprint: { w: 1, h: 2 },
    armor: "building",
    radius: 120,
    buildable: true,
    levels: [
      { hp: 1600, vision: 420, produces: ["builder", "tank", "hover-tank", "artillery"] },
      {
        hp: 2800,
        vision: 460,
        produces: ["builder", "tank", "hover-tank", "artillery", "heavy-tank", "laser-tank", "missile-vehicle", "combat-engineer"],
        upgradeCost: 1600,
        upgradeTime: 26
      }
    ]
  },
  "air-factory": {
    kind: "air-factory",
    name: "Air Factory",
    description: "Builds aircraft. Tier 2 unlocks the bomber.",
    cost: 1800,
    buildTime: 20,
    footprint: { w: 2, h: 1 },
    armor: "building",
    radius: 120,
    buildable: true,
    levels: [
      { hp: 1500, vision: 440, produces: ["gunship", "interceptor"] },
      {
        hp: 2600,
        vision: 480,
        produces: ["gunship", "interceptor", "bomber"],
        upgradeCost: 2000,
        upgradeTime: 28
      }
    ]
  },
  turret: {
    kind: "turret",
    name: "Turret",
    description:
      "Ground defence gun. Fit the twin-cannon Gun 2, the three-barrel Gun 3, a long-range Artillery mount, or a short-range Fire projector.",
    cost: 600,
    buildTime: 10,
    footprint: { w: 2, h: 2 },
    armor: "building",
    radius: 60,
    buildable: true,
    levels: [
      {
        hp: 900,
        vision: 430,
        weapon: {
          damage: 22,
          damageType: "bullet",
          range: 320,
          cooldown: 0.5,
          projectile: "bullet",
          projectileSpeed: 1000,
          targets: "ground"
        }
      },
      {
        name: "Gun 2",
        hp: 1250,
        vision: 470,
        upgradeCost: 900,
        upgradeTime: 16,
        weapon: {
          damage: 22,
          damageType: "bullet",
          range: 345,
          cooldown: 0.25,
          projectile: "bullet",
          projectileSpeed: 1050,
          targets: "ground"
        }
      },
      {
        name: "Gun 3",
        hp: 1550,
        vision: 500,
        upgradeCost: 1700,
        upgradeTime: 26,
        requires: 2,
        weapon: {
          damage: 26,
          damageType: "bullet",
          range: 415,
          cooldown: 0.21,
          projectile: "bullet",
          projectileSpeed: 1100,
          targets: "ground"
        }
      },
      {
        name: "Artillery",
        hp: 1400,
        vision: 540,
        upgradeCost: 2200,
        upgradeTime: 30,
        requires: 1,
        weapon: {
          damage: 95,
          damageType: "cannon",
          range: 720,
          cooldown: 3.2,
          projectile: "shell",
          projectileSpeed: 640,
          targets: "ground",
          splashRadius: 70
        }
      },
      {
        name: "Fire",
        hp: 1300,
        vision: 460,
        upgradeCost: 1500,
        upgradeTime: 22,
        requires: 1,
        weapon: {
          damage: 6,
          damageType: "cannon",
          range: 190,
          cooldown: 0.08,
          // A pressurised flame jet, not a shell: the projectile renders as a
          // fire tongue and is short-lived enough to read as a continuous
          // stream at the turret's fire rate.
          projectile: "flame",
          projectileSpeed: 460,
          targets: "ground",
          splashRadius: 46
        }
      }
    ]
  },
  "aa-turret": {
    kind: "aa-turret",
    name: "AA Turret",
    description: "Surface-to-air missile battery. Cannot engage ground targets.",
    cost: 800,
    buildTime: 11,
    footprint: { w: 2, h: 2 },
    armor: "building",
    radius: 60,
    buildable: true,
    levels: [
      {
        hp: 850,
        vision: 480,
        weapon: {
          damage: 46,
          damageType: "missile",
          range: 420,
          cooldown: 1,
          projectile: "missile",
          projectileSpeed: 900,
          targets: "air",
          interceptable: true
        }
      },
      {
        hp: 1300,
        vision: 520,
        upgradeCost: 1000,
        upgradeTime: 20,
        weapon: {
          damage: 75,
          damageType: "missile",
          range: 470,
          cooldown: 0.85,
          projectile: "missile",
          projectileSpeed: 1000,
          targets: "air",
          interceptable: true
        }
      }
    ]
  },
  "repair-bay": {
    kind: "repair-bay",
    name: "Repair Bay",
    description: "Repairs friendly units and structures, and accelerates nearby construction.",
    cost: 1000,
    buildTime: 13,
    footprint: { w: 3, h: 3 },
    armor: "building",
    radius: 92,
    buildable: true,
    levels: [{ hp: 1200, vision: 380, repairAura: { radius: 320, rate: 24, buildRate: 1.1 } }]
  },
  "laser-defense": {
    kind: "laser-defense",
    name: "Laser Defense",
    description: "Shoots down incoming shells and missiles. Lasers and bombs slip through.",
    cost: 1600,
    buildTime: 18,
    footprint: { w: 2, h: 2 },
    armor: "building",
    radius: 62,
    buildable: true,
    levels: [
      { hp: 1300, vision: 470, interceptRadius: 420 },
      { hp: 2000, vision: 500, interceptRadius: 480, upgradeCost: 1400, upgradeTime: 24 }
    ]
  }
};

export function buildingDefinition(kind: BuildingKind): BuildingDefinition {
  return BUILDING_DEFINITIONS[kind];
}

export function buildingLevel(kind: BuildingKind, level: number) {
  const def = BUILDING_DEFINITIONS[kind];
  const index = Math.min(Math.max(level, 1), def.levels.length) - 1;
  return def.levels[index];
}

export interface AvailableUpgrade {
  /** 1-based level this upgrade installs. */
  level: number;
  entry: BuildingLevel;
}

/**
 * Upgrades that may be started from `currentLevel`, in table order. A tier is
 * reachable when its `requires` (default: the previous tier) matches the
 * installed level, so linear rosters list exactly one option while branch
 * rosters (the turret) list every open path.
 */
export function availableUpgrades(kind: BuildingKind, currentLevel: number): AvailableUpgrade[] {
  const def = BUILDING_DEFINITIONS[kind];
  const options: AvailableUpgrade[] = [];
  def.levels.forEach((entry, index) => {
    const level = index + 1;
    if (level === currentLevel) return;
    if (!entry.upgradeCost || !entry.upgradeTime) return;
    if ((entry.requires ?? level - 1) !== currentLevel) return;
    options.push({ level, entry });
  });
  return options;
}

export const BUILDING_KINDS = Object.keys(BUILDING_DEFINITIONS) as BuildingKind[];

export const BUILDABLE_BUILDINGS: BuildingKind[] = BUILDING_KINDS.filter(
  (kind) => BUILDING_DEFINITIONS[kind].buildable
);
