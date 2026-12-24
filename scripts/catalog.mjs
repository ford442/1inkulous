//
// The catalog: content/catalog.json is the one place the spell, role, hut
// kind and vehicle rows are written. This module reads it, checks it, and renders the two
// files the rest of the repo builds on:
//
//   cpp/include/1inkulous/catalog.gen.hpp   enum class values, counts and the
//                                           constexpr tables
//   src/sim/catalog.gen.ts                  the const objects and types, counts,
//                                           display names and hotkeys
//
// `npm run gen:catalog` writes them; `npm run test:abi` (via gen-catalog.mjs
// --check) fails when either has drifted from the JSON. Row order is the enum
// value, which crosses the ABI and goes into the state hash, so rows are only
// ever appended.
//
// Only data lives here. What a spell *does* is a `case` in Shamans::apply; the
// enum is an `enum class` and the switches have no `default:`, so a row with no
// `case` does not compile under -Wall -Werror.

import { readFileSync } from 'node:fs'

export const CATALOG = 'content/catalog.json'
export const CPP_OUT = 'cpp/include/1inkulous/catalog.gen.hpp'
export const TS_OUT = 'src/sim/catalog.gen.ts'

const root = new URL('../', import.meta.url)
export const read = (path) => readFileSync(new URL(path, root), 'utf8')

// --- reading and checking ---------------------------------------------------

// Every column of every table, with how it is checked. The generated C++ and
// TypeScript are written from these lists, so a column is added here once.
const SPELL_COLUMNS = [
  { key: 'cost', cpp: 'cost', kind: 'double' },
  { key: 'range', cpp: 'range', kind: 'double' },
  { key: 'radius', cpp: 'radius', kind: 'double' },
  { key: 'castSeconds', cpp: 'cast_seconds', kind: 'double' },
  { key: 'cooldownSeconds', cpp: 'cooldown_seconds', kind: 'double' },
]
const ROLE_COLUMNS = [
  { key: 'speed', cpp: 'speed', kind: 'double' },
  { key: 'damagePerSecond', cpp: 'damage_per_second', kind: 'double' },
  { key: 'reach', cpp: 'reach', kind: 'double' },
  { key: 'aggro', cpp: 'aggro', kind: 'double' },
  { key: 'shotDamage', cpp: 'shot_damage', kind: 'double' },
  { key: 'shotSeconds', cpp: 'shot_seconds', kind: 'double' },
  { key: 'convertSeconds', cpp: 'convert_seconds', kind: 'double' },
  { key: 'sight', cpp: 'sight', kind: 'double' },
]
const HUT_COLUMNS = [
  { key: 'capacity', cpp: 'capacity', kind: 'int' },
  { key: 'wood', cpp: 'wood', kind: 'int' },
  { key: 'trains', cpp: 'trains', kind: 'role' },
  { key: 'traineeWood', cpp: 'trainee_wood', kind: 'int' },
  { key: 'trainSeconds', cpp: 'train_seconds', kind: 'double' },
  { key: 'garrison', cpp: 'garrison', kind: 'bool' },
  { key: 'launches', cpp: 'launches', kind: 'bool' },
  { key: 'footprint', cpp: 'footprint', kind: 'double' },
  { key: 'sight', cpp: 'sight', kind: 'double' },
]
const VEHICLE_COLUMNS = [
  { key: 'capacity', cpp: 'capacity', kind: 'int' },
  { key: 'speed', cpp: 'speed', kind: 'double' },
  { key: 'health', cpp: 'health', kind: 'double' },
  { key: 'wood', cpp: 'wood', kind: 'int' },
  { key: 'buildSeconds', cpp: 'build_seconds', kind: 'double' },
  { key: 'sight', cpp: 'sight', kind: 'double' },
]

/** The most roles the instance flags have room for (three bits). */
const MAX_ROLES = 8

const IDENTIFIER = /^[a-z][A-Za-z0-9]*$/

export function loadCatalog(text = read(CATALOG)) {
  const catalog = JSON.parse(text)
  const problems = []
  const fail = (message) => problems.push(message)

  const table = (name, columns, extra) => {
    const rows = catalog[name]
    if (!Array.isArray(rows) || rows.length === 0) {
      fail(`${name} must be a non-empty array`)
      return []
    }
    const seen = new Set()
    rows.forEach((row, index) => {
      const where = `${name}[${index}]${typeof row.id === 'string' ? ` (${row.id})` : ''}`
      if (typeof row.id !== 'string' || !IDENTIFIER.test(row.id)) {
        fail(`${where}: id must be a camelCase identifier`)
      } else if (seen.has(row.id)) {
        fail(`${where}: id is used twice`)
      }
      seen.add(row.id)
      for (const { key, kind } of columns) {
        const value = row[key]
        if (kind === 'double' && !(typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
          fail(`${where}: ${key} must be a finite number, 0 or more`)
        } else if (kind === 'int' && !(Number.isInteger(value) && value >= 0)) {
          fail(`${where}: ${key} must be a whole number, 0 or more`)
        } else if (kind === 'bool' && typeof value !== 'boolean') {
          fail(`${where}: ${key} must be true or false`)
        } else if (kind === 'role' && !catalog.roles?.some((role) => role.id === value)) {
          fail(`${where}: ${key} must name a role, not ${JSON.stringify(value)}`)
        }
      }
      if (typeof row.note !== 'string') fail(`${where}: note must be a string (it becomes the comment)`)
      extra?.(row, where)
    })
    return rows
  }

  const hotkeys = new Set()
  table('spells', SPELL_COLUMNS, (row, where) => {
    if (typeof row.name !== 'string' || row.name === '') fail(`${where}: name must be text`)
    if (typeof row.hotkey !== 'string' || !/^Key[A-Z]$/.test(row.hotkey)) {
      fail(`${where}: hotkey must be a KeyboardEvent.code like "KeyL"`)
    } else if (hotkeys.has(row.hotkey)) {
      fail(`${where}: hotkey ${row.hotkey} is used by another spell`)
    }
    hotkeys.add(row.hotkey)
  })
  const roles = table('roles', ROLE_COLUMNS, (row, where) => {
    if (typeof row.name !== 'string' || typeof row.plural !== 'string') fail(`${where}: name and plural must be text`)
  })
  if (roles.length > MAX_ROLES) fail(`roles: ${roles.length} rows, but the instance flags have room for ${MAX_ROLES}`)
  if (roles[0]?.id !== 'brave') fail('roles: the first role (value 0, what everyone is born) must be "brave"')
  table('hutKinds', HUT_COLUMNS, (row, where) => {
    if (typeof row.text !== 'string' || row.text === '') fail(`${where}: text must be text`)
    if (row.capacity === 0) fail(`${where}: capacity must be at least 1`)
    if (row.launches && (row.trains !== 'brave' || row.garrison)) {
      fail(`${where}: a kind that launches vehicles neither trains nor garrisons`)
    }
  })
  table('vehicles', VEHICLE_COLUMNS, (row, where) => {
    if (typeof row.name !== 'string' || typeof row.plural !== 'string') fail(`${where}: name and plural must be text`)
    if (row.capacity === 0) fail(`${where}: capacity must be at least 1`)
    if (!(row.speed > 0) || !(row.health > 0)) fail(`${where}: speed and health must be above 0`)
  })
  if (catalog.vehicles?.[0]?.id !== 'boat') fail('vehicles: the first vehicle (value 0) must be "boat"')

  const shaman = catalog.shaman
  if (!(typeof shaman?.sight === 'number' && Number.isFinite(shaman.sight) && shaman.sight >= 0)) {
    fail('shaman.sight must be a finite number, 0 or more')
  }
  if (typeof shaman?.note !== 'string') fail('shaman.note must be a string (it becomes the comment)')

  const personalities = catalog.personalities
  if (!Array.isArray(personalities) || personalities.length === 0 || !personalities.every((id) => typeof id === 'string' && IDENTIFIER.test(id))) {
    fail('personalities must be a non-empty array of camelCase names')
  } else if (new Set(personalities).size !== personalities.length) {
    fail('personalities: a name is used twice')
  }

  if (problems.length > 0) {
    throw new Error(`${CATALOG} is not valid:\n  ${problems.join('\n  ')}`)
  }
  return catalog
}

// --- naming -----------------------------------------------------------------

const pascal = (id) => id[0].toUpperCase() + id.slice(1)
const enumerator = (id) => `k${pascal(id)}`

// --- C++ --------------------------------------------------------------------

const cppNumber = (value) => (Number.isInteger(value) ? value.toFixed(1) : String(value))

/** Wraps `text` into `// ` comment lines no wider than `width`, indented. */
function comment(text, indent, width = 96) {
  const lines = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    if (line !== '' && indent.length + 3 + line.length + 1 + word.length > width) {
      lines.push(line)
      line = word
    } else {
      line = line === '' ? word : `${line} ${word}`
    }
  }
  if (line !== '') lines.push(line)
  return lines.map((l) => `${indent}// ${l}`).join('\n')
}

function cppCell(column, row) {
  const value = row[column.key]
  switch (column.kind) {
    case 'double':
      return cppNumber(value)
    case 'int':
      return String(value)
    case 'bool':
      return value ? 'true' : 'false'
    case 'role':
      return `Role::${enumerator(value)}`
    default:
      throw new Error(`unknown column kind ${column.kind}`)
  }
}

function cppEnum(name, ids, count) {
  const rows = ids.map((id, index) => `  ${enumerator(id)} = ${index},`).join('\n')
  return `enum class ${name} : std::int32_t {\n${rows}\n};\nconstexpr std::int32_t k${name}Count = ${count};`
}

function cppTable(type, name, countSymbol, columns, rows, title) {
  const body = rows
    .map((row) => {
      const cells = columns.map((column) => cppCell(column, row)).join(', ')
      return `${comment(`${title(row)}. ${row.note}`, '    ')}\n    {${cells}},`
    })
    .join('\n')
  return `constexpr ${type} ${name}[${countSymbol}] = {\n${body}\n};`
}

export function renderCpp(catalog = loadCatalog()) {
  const { spells, roles, hutKinds, vehicles } = catalog
  const spellIds = spells.map((s) => s.id)
  const roleIds = roles.map((r) => r.id)
  const hutIds = hutKinds.map((h) => h.id)
  const vehicleIds = vehicles.map((v) => v.id)
  return `// GENERATED by scripts/gen-catalog.mjs from ${CATALOG}. Do not edit by hand:
// change the catalog and run \`npm run gen:catalog\`. \`npm run test:abi\` fails when
// this file is not what the catalog produces.
//
// What lives here is the data: which spells, roles, hut kinds and vehicles there are, the
// values they cross the ABI as, and their numbers. What a spell does lives in
// Shamans::apply, a switch over Spell with no \`default:\`, so a row added here
// without a \`case\` there does not compile (-Wswitch under -Werror).

// clang-format off
#pragma once

#include <cstdint>

namespace inkulous {

// --- Spells -----------------------------------------------------------------

// Values cross the ABI as ints.
${cppEnum('Spell', spellIds, spells.length)}

// What every spell has, whatever it does. Lengths are world units along the
// surface.
struct SpellRules {
  // Mana, spent when the cast completes.
  double cost;
  // Furthest the target may be from the shaman — for a bridge, both ends —
  // when the cast starts and for as long as it lasts.
  double range;
  // Radius of the disc it writes; for a bridge, of each stamp along it.
  double radius;
  // How long she stands casting before it lands.
  double cast_seconds;
  // How long after it lands before the tribe may cast it again.
  double cooldown_seconds;
};

${cppTable('SpellRules', 'kSpellRules', 'kSpellCount', SPELL_COLUMNS, spells, (row) => row.name)}

// --- Roles ------------------------------------------------------------------

// What a follower is for. Everyone is born a brave; a training hut, a temple
// or a fire hut turns a brave into one of the others. The shaman is not a
// role but a flag on a brave. Values cross the ABI as ints.
${cppEnum('Role', roleIds, roles.length)}
static_assert(kRoleCount <= ${MAX_ROLES}, "roles ride in three bits of the instance flags");

// What a role changes, and nothing else: how fast it walks, how it fights and
// how far it looks for someone to fight.
struct RoleStats {
  // Multiplies the set's walking speed.
  double speed;
  // Health taken per second from one enemy in reach, hand to hand. Zero: does
  // not strike.
  double damage_per_second;
  // Centre to centre, in world units along the ground: how close it must be
  // to strike, to shoot or to preach.
  double reach;
  // How far an idle one looks for an enemy to take on, and chases it.
  // Zero: never seeks anyone out (a brave, the shaman).
  double aggro;
  // A shot: health one bolt takes, and the seconds before the next. Zero
  // damage: no ranged attack.
  double shot_damage;
  double shot_seconds;
  // Seconds of uninterrupted preaching that turn someone. Zero: does not
  // preach.
  double convert_seconds;
  // How far it sees, in world units along the ground: its tribe's fog of war
  // lifts this far round it.
  double sight;
};

${cppTable('RoleStats', 'kRoleStats', 'kRoleCount', ROLE_COLUMNS, roles, (row) => pascal(row.name))}

// --- The shaman -------------------------------------------------------------

${comment(catalog.shaman.note, '')}
constexpr double kShamanSight = ${cppNumber(catalog.shaman.sight)};

// --- Hut kinds --------------------------------------------------------------

// What a building is for. Values cross the ABI as ints.
${cppEnum('HutKind', hutIds, hutKinds.length)}

// One kind's numbers: what it holds, what it costs, what it makes.
struct HutRules {
  // People inside at once.
  std::int32_t capacity;
  // Wood to build one (a tribe's first dwelling is free).
  std::int32_t wood;
  // Whom a trainee comes out as; a brave for a kind that trains nobody.
  Role trains;
  // Wood a trainee's kit costs, paid at the door, and the seconds it takes.
  std::int32_t trainee_wood;
  double train_seconds;
  // Takes a fighter, not a brave, and shoots with him.
  bool garrison;
  // Takes a brave who builds a vehicle and launches it beside the pad; the
  // vehicle row says what that costs and how long it takes.
  bool launches;
  // Radius of the pad, in world units on the unit planet: the ring of ground
  // under the walls that has to be dry and level, and the placeholder mesh.
  double footprint;
  // How far its tribe sees from it, in world units along the ground.
  double sight;
};

${cppTable('HutRules', 'kHutRules', 'kHutKindCount', HUT_COLUMNS, hutKinds, (row) => pascal(row.text))}

// --- Vehicles ---------------------------------------------------------------

// What carries followers where they cannot walk. Values cross the ABI as ints.
${cppEnum('Vehicle', vehicleIds, vehicles.length)}

// One vehicle's numbers.
struct VehicleRules {
  // Passengers aboard at once.
  std::int32_t capacity;
  // Multiplies the follower set's walking speed.
  double speed;
  // Health it is launched with; at none it sinks with everyone aboard.
  double health;
  // Wood one costs, paid as the builder goes into the yard, and the seconds
  // the build takes.
  std::int32_t wood;
  double build_seconds;
  // How far its tribe sees from it, in world units along the ground.
  double sight;
};

${cppTable('VehicleRules', 'kVehicleRules', 'kVehicleCount', VEHICLE_COLUMNS, vehicles, (row) => pascal(row.name))}

}  // namespace inkulous
`
}

// --- TypeScript ---------------------------------------------------------------

const tsString = (text) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
const tsNumber = (value) => String(value)

function tsEnumBlock({ type, ids, doc, listName, countName, idsName }) {
  const members = ids.map((id, index) => `  ${id}: ${index},`).join('\n')
  const list = ids.map((id) => `${type}.${id}`).join(', ')
  return `${doc}
export const ${type} = {
${members}
} as const
export type ${type} = (typeof ${type})[keyof typeof ${type}]
/** The catalog's name for each one, in id order: the keys of \`${type}\`. */
export const ${idsName} = [${ids.map(tsString).join(', ')}] as const
export type ${type}Id = (typeof ${idsName})[number]
/** Every one, in id order. */
export const ${listName}: readonly ${type}[] = [${list}]
export const ${countName} = ${ids.length}`
}

function tsRows(name, type, columns, rows, extra = []) {
  const fields = [...extra, ...columns.map((column) => column.key)]
  const lines = rows.map((row) => {
    const cells = fields.map((key) => {
      const value = row[key]
      return `${key}: ${typeof value === 'string' ? tsString(value) : typeof value === 'number' ? tsNumber(value) : String(value)}`
    })
    return `  [${type}.${row.id}]: { id: ${tsString(row.id)}, ${cells.join(', ')} },`
  })
  return `{\n${lines.join('\n')}\n}`
}

export function renderTs(catalog = loadCatalog()) {
  const { spells, roles, hutKinds, vehicles, personalities } = catalog
  const spellType = tsEnumBlock({
    type: 'Spell',
    ids: spells.map((s) => s.id),
    doc: '/** The shaman\'s spells. Mirrors inkulous::Spell; the values cross the ABI as ints. */',
    listName: 'SPELLS',
    countName: 'SPELL_COUNT',
    idsName: 'SPELL_IDS',
  })
  const roleType = tsEnumBlock({
    type: 'Role',
    ids: roles.map((r) => r.id),
    doc: '/**\n * What a follower is for. Mirrors inkulous::Role; the core packs it into the instance\n * flags from bit ROLE_SHIFT up. The shaman is a flag, not a role.\n */',
    listName: 'ROLES',
    countName: 'ROLE_COUNT',
    idsName: 'ROLE_IDS',
  })
  const hutType = tsEnumBlock({
    type: 'HutKind',
    ids: hutKinds.map((h) => h.id),
    doc: '/** What a building is for. Mirrors inkulous::HutKind; the values cross the ABI as ints. */',
    listName: 'HUT_KINDS',
    countName: 'HUT_KIND_COUNT',
    idsName: 'HUT_KIND_IDS',
  })

  const vehicleType = tsEnumBlock({
    type: 'Vehicle',
    ids: vehicles.map((v) => v.id),
    doc: '/** What carries followers where they cannot walk. Mirrors inkulous::Vehicle. */',
    listName: 'VEHICLES',
    countName: 'VEHICLE_COUNT',
    idsName: 'VEHICLE_IDS',
  })
  const vehicleRows = tsRows('VEHICLE_ROWS', 'Vehicle', VEHICLE_COLUMNS, vehicles, ['name', 'plural'])
  const spellRows = tsRows('SPELL_ROWS', 'Spell', SPELL_COLUMNS, spells, ['name', 'hotkey'])
  const roleRows = tsRows('ROLE_ROWS', 'Role', ROLE_COLUMNS, roles, ['name', 'plural'])
  const hutRows = tsRows('HUT_KIND_ROWS', 'HutKind', HUT_COLUMNS, hutKinds, ['text'])

  const names = (type, rows, field) =>
    `{\n${rows.map((row) => `  [${type}.${row.id}]: ${tsString(row[field])},`).join('\n')}\n}`
  const roleNames = `{\n${roles.map((row) => `  [Role.${row.id}]: [${tsString(row.name)}, ${tsString(row.plural)}],`).join('\n')}\n}`

  return `// GENERATED by scripts/gen-catalog.mjs from ${CATALOG}. Do not edit by hand:
// change the catalog and run \`npm run gen:catalog\`. \`npm run test:abi\` fails when
// this file is not what the catalog produces.
//
// The ids, counts, display names and hotkeys of the spells, roles, hut kinds and vehicles,
// and the numbers the core was built with (the core reports the same ones through
// the ABI; the tests compare them). src/sim/spell.ts, role.ts and hutSite.ts
// re-export from here and add what is not data.

${spellType}

/** What the HUD calls each spell. */
export const SPELL_NAMES: Readonly<Record<Spell, string>> = ${names('Spell', spells, 'name')}

/**
 * The key that aims each spell, as a \`KeyboardEvent.code\`. Clear of the brush
 * (C), huts (B, T, Y, U, I), the shaman (F), the camera (WASD, arrows, Q, E,
 * digits, Home) and the brush's [ and ].
 */
export const SPELL_HOTKEYS: Readonly<Record<Spell, string>> = ${names('Spell', spells, 'hotkey')}

export type SpellRow = {
  readonly id: SpellId
  readonly name: string
  readonly hotkey: string
${SPELL_COLUMNS.map((c) => `  readonly ${c.key}: number`).join('\n')}
}
/** Every spell's row in the catalog. */
export const SPELL_ROWS: Readonly<Record<Spell, SpellRow>> = ${spellRows}

${roleType}

/** What the HUD calls one, and several. */
export const ROLE_NAMES: Readonly<Record<Role, readonly [string, string]>> = ${roleNames}

export type RoleRow = {
  readonly id: RoleId
  readonly name: string
  readonly plural: string
${ROLE_COLUMNS.map((c) => `  readonly ${c.key}: number`).join('\n')}
}
/** Every role's row in the catalog. */
export const ROLE_ROWS: Readonly<Record<Role, RoleRow>> = ${roleRows}

/** How far the shaman sees, in world units along the ground. */
export const SHAMAN_SIGHT = ${tsNumber(catalog.shaman.sight)}

${hutType}

/** What the HUD calls each kind. */
export const HUT_KIND_TEXT: Readonly<Record<HutKind, string>> = ${names('HutKind', hutKinds, 'text')}

export type HutKindRow = {
  readonly id: HutKindId
  readonly text: string
${HUT_COLUMNS.map((c) => `  readonly ${c.key}: ${c.kind === 'bool' ? 'boolean' : c.kind === 'role' ? 'RoleId' : 'number'}`).join('\n')}
}
/** Every hut kind's row in the catalog. */
export const HUT_KIND_ROWS: Readonly<Record<HutKind, HutKindRow>> = ${hutRows}

${vehicleType}

export type VehicleRow = {
  readonly id: VehicleId
  readonly name: string
  readonly plural: string
${VEHICLE_COLUMNS.map((c) => `  readonly ${c.key}: number`).join('\n')}
}
/** Every vehicle's row in the catalog. */
export const VEHICLE_ROWS: Readonly<Record<Vehicle, VehicleRow>> = ${vehicleRows}

/**
 * The names a scenario may give an AI tribe. TypeScript only: the core takes
 * weights, not names. The weights of each are in src/world/personalities.ts,
 * which has to name every one of these.
 */
export const PERSONALITY_NAMES = [${personalities.map(tsString).join(', ')}] as const
export type PersonalityName = (typeof PERSONALITY_NAMES)[number]
`
}

/** The generated files, as `{ path, wanted, from }` for the writer and the drift check. */
export function outputs() {
  const catalog = loadCatalog()
  return [
    { path: CPP_OUT, wanted: renderCpp(catalog), from: CATALOG },
    { path: TS_OUT, wanted: renderTs(catalog), from: CATALOG },
  ]
}

