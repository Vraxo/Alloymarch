import type { UnitDefinition, UnitKind } from "../game/types";

/**
 * Declarative unit roster. Numbers are tuned as a Rusted Warfare-flavoured
 * vertical slice: credits are the only resource, prices sit in the same
 * 500-4000 band, and armour classes give each weapon a role.
 */

export const UNIT_DEFINITIONS: Record<UnitKind, UnitDefinition> = {
  builder: {
    kind: "builder",
    name: "Builder",
    role: "builder",
    description: "Constructs and repairs buildings. Unarmed and fragile — escort it.",
    cost: 500,
    buildTime: 7,
    hp: 170,
    armor: "light",
    domain: "ground",
    radius: 10,
    speed: 132,
    vision: 360,
    builder: { buildRate: 1, repairRate: 45, range: 96 },
    tier: 1
  },
  scout: {
    kind: "scout",
    name: "Scout",
    role: "combat",
    description: "Fast, long-sighted raider with a light gun that plinks at ground and air.",
    cost: 700,
    buildTime: 8,
    hp: 210,
    armor: "light",
    domain: "ground",
    radius: 11,
    speed: 196,
    vision: 660,
    weapon: {
      damage: 9,
      damageType: "bullet",
      range: 210,
      cooldown: 0.45,
      projectile: "bullet",
      projectileSpeed: 950,
      targets: "both"
    },
    tier: 1
  },
  tank: {
    kind: "tank",
    name: "Tank",
    role: "combat",
    description: "Cheap, dependable line tank. Ground targets only.",
    cost: 900,
    buildTime: 10,
    hp: 430,
    armor: "heavy",
    domain: "ground",
    radius: 14,
    speed: 112,
    vision: 400,
    weapon: {
      damage: 34,
      damageType: "cannon",
      range: 250,
      cooldown: 0.9,
      projectile: "shell",
      projectileSpeed: 720,
      targets: "ground",
      interceptable: true
    },
    tier: 1
  },
  "hover-tank": {
    kind: "hover-tank",
    name: "Hover Tank",
    role: "combat",
    description: "Lightly armoured skirmisher that can shoot ground and air on the move.",
    cost: 1100,
    buildTime: 11,
    hp: 320,
    armor: "light",
    domain: "ground",
    radius: 14,
    speed: 134,
    vision: 410,
    weapon: {
      damage: 16,
      damageType: "bullet",
      range: 230,
      cooldown: 0.5,
      projectile: "bullet",
      projectileSpeed: 1000,
      targets: "both"
    },
    tier: 1
  },
  artillery: {
    kind: "artillery",
    name: "Artillery",
    role: "combat",
    description: "Long-range splash gun. Must stop to reload and fire.",
    cost: 1500,
    buildTime: 14,
    hp: 280,
    armor: "light",
    domain: "ground",
    radius: 14,
    speed: 80,
    vision: 440,
    weapon: {
      damage: 95,
      damageType: "cannon",
      range: 520,
      cooldown: 4.2,
      projectile: "shell",
      projectileSpeed: 470,
      targets: "ground",
      splashRadius: 95,
      interceptable: true,
      requiresStop: true
    },
    tier: 1
  },
  "heavy-tank": {
    kind: "heavy-tank",
    name: "Heavy Tank",
    role: "combat",
    description: "Tier 2 battle tank: thick armour, hard hits, engages air as well as ground.",
    cost: 2200,
    buildTime: 16,
    hp: 760,
    armor: "heavy",
    domain: "ground",
    radius: 17,
    speed: 92,
    vision: 430,
    weapon: {
      damage: 42,
      damageType: "cannon",
      range: 270,
      cooldown: 0.75,
      projectile: "shell",
      projectileSpeed: 760,
      targets: "both",
      interceptable: true
    },
    tier: 2
  },
  "laser-tank": {
    kind: "laser-tank",
    name: "Laser Tank",
    role: "combat",
    description: "Slow-loading beam tank. Lasers ignore projectile interception.",
    cost: 2600,
    buildTime: 17,
    hp: 540,
    armor: "heavy",
    domain: "ground",
    radius: 15,
    speed: 100,
    vision: 440,
    weapon: {
      damage: 130,
      damageType: "laser",
      range: 330,
      cooldown: 2.4,
      projectile: "beam",
      projectileSpeed: 0,
      targets: "ground"
    },
    tier: 2
  },
  "missile-vehicle": {
    kind: "missile-vehicle",
    name: "Missile Vehicle",
    role: "combat",
    description: "Dedicated anti-air battery with a long reach and thin plating.",
    cost: 1800,
    buildTime: 14,
    hp: 300,
    armor: "light",
    domain: "ground",
    radius: 13,
    speed: 104,
    vision: 540,
    weapon: {
      damage: 65,
      damageType: "missile",
      range: 470,
      cooldown: 2.6,
      projectile: "missile",
      projectileSpeed: 620,
      targets: "air",
      interceptable: true
    },
    tier: 2
  },
  "combat-engineer": {
    kind: "combat-engineer",
    name: "Combat Engineer",
    role: "builder",
    description: "Tier 2 engineer: builds faster, repairs vehicles and structures, lightly armed.",
    cost: 2000,
    buildTime: 15,
    hp: 950,
    armor: "heavy",
    domain: "ground",
    radius: 12,
    speed: 122,
    vision: 420,
    builder: { buildRate: 1.6, repairRate: 90, range: 112 },
    weapon: {
      damage: 18,
      damageType: "bullet",
      range: 200,
      cooldown: 0.8,
      projectile: "bullet",
      projectileSpeed: 950,
      targets: "both"
    },
    tier: 2
  },
  gunship: {
    kind: "gunship",
    name: "Gunship",
    role: "air",
    description: "Air-superiority gunship. Strafes ground forces but cannot hit aircraft.",
    cost: 1700,
    buildTime: 14,
    hp: 430,
    armor: "air",
    domain: "air",
    radius: 15,
    speed: 158,
    vision: 560,
    weapon: {
      damage: 20,
      damageType: "bullet",
      range: 230,
      cooldown: 0.35,
      projectile: "bullet",
      projectileSpeed: 1050,
      targets: "ground"
    },
    tier: 2
  },
  bomber: {
    kind: "bomber",
    name: "Bomber",
    role: "air",
    description: "Drops heavy bombs that shred buildings and clustered ground units.",
    cost: 2400,
    buildTime: 17,
    hp: 520,
    armor: "air",
    domain: "air",
    radius: 18,
    speed: 168,
    vision: 560,
    weapon: {
      damage: 160,
      damageType: "bomb",
      range: 120,
      cooldown: 3.2,
      projectile: "bomb",
      projectileSpeed: 260,
      targets: "ground",
      splashRadius: 110,
      interceptable: false
    },
    tier: 2
  },
  interceptor: {
    kind: "interceptor",
    name: "Interceptor",
    role: "air",
    description: "Fast anti-air fighter. Helpless against ground targets.",
    cost: 1500,
    buildTime: 12,
    hp: 320,
    armor: "air",
    domain: "air",
    radius: 14,
    speed: 280,
    vision: 620,
    weapon: {
      damage: 48,
      damageType: "missile",
      range: 300,
      cooldown: 0.85,
      projectile: "missile",
      projectileSpeed: 1400,
      targets: "air",
      interceptable: true
    },
    tier: 2
  }
};

export function unitDefinition(kind: UnitKind): UnitDefinition {
  return UNIT_DEFINITIONS[kind];
}

export const UNIT_KINDS = Object.keys(UNIT_DEFINITIONS) as UnitKind[];
