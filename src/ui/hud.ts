import type { DragRect } from '../input/input'
import { BUILD_KEYS, kindName, siteProblem, woodCost, type HutGhost } from '../game/huts'
import { Role, ROLE_NAMES, ROLES } from '../sim/role'
import { SPELL_NAMES, spellProblem, type SpellPreview, type SpellSlot } from '../game/shaman'
import type { SpellCast } from '../sim/simulation'
import { SpellResult, type Spell } from '../sim/spell'
import { HutKind, HutSite } from '../sim/hutSite'
import { AI_ACTION_TEXT } from '../sim/ai'
import { clock, type MatchOutcome, type TribeReadout } from '../world/match'
import type { AudioState } from '../audio/engine'
import { clampFraction, loadingPercent, loadingText, type LoadingReadout } from './loading'

/** The slice of the terrain brush the HUD reports on. */
export type BrushReadout = {
  readonly armed: boolean
  readonly brushRadius: number
  readonly brushStrength: number
}

/** The slice of the simulation core the HUD reports on. */
/** A lockstep match as the HUD reports it; null in single player. */
export type NetReadout = {
  /** The players this page has been held up by: "Red". Empty when nobody is late. */
  readonly waitingFor: readonly string[]
  /** Steps ahead of the clock this page's orders land. */
  readonly delay: number
  /** Round trip to the slowest peer, ms. */
  readonly rttMs: number
  /** The latest thing to say about the match: a player gone, the AI taking over. */
  readonly notice: string | null
}

/** The match's line: who it is waiting for, or how the link stands. Pure. */
export function netLine(net: NetReadout): string {
  if (net.waitingFor.length > 0) {
    return `waiting for ${net.waitingFor.join(', ')}…`
  }
  const link = `lockstep · ${net.delay} step${net.delay === 1 ? '' : 's'} input delay · ${Math.round(net.rttMs)} ms round trip`
  return net.notice ? `${link} · ${net.notice}` : link
}

export type SimulationReadout = {
  readonly version: string
  readonly stepCount: number
  readonly elapsedMs: number
}

/** The slice of the follower set the HUD reports on. */
export type FollowerReadout = {
  readonly count: number
  readonly selectedCount: number
  readonly walkingCount: number
  readonly warriorCount: number
  /** The player's followers of each role, shaman left out, in Role order. */
  readonly roleCounts?: readonly number[]
  /** The selected ones of each role, in Role order. */
  readonly selectedRoleCounts?: readonly number[]
}

/** The slice of the huts the HUD reports on. */
export type HutReadout = {
  readonly building: boolean
  readonly buildKind: HutKind | null
  /** Wood the player's next dwelling and training hut cost. */
  readonly dwellingCost: number
  readonly trainingCost: number
  /** Wood the next hut of each kind costs, in HutKind order. Falls back to the two above. */
  readonly costs?: readonly number[]
  readonly ghost: HutGhost | null
  readonly count: number
  readonly housedCount: number
  readonly capacity: number
  readonly population: number
  readonly notice: string | null
}

/** The slice of the shaman the HUD reports on. */
export type ShamanReadout = {
  readonly id: number
  readonly fallen: boolean
  readonly returnSteps: number
  readonly mana: number
  readonly manaMax: number
  readonly income: number
  readonly wood: number
  readonly aiming: Spell | null
  readonly preview: SpellPreview | null
  readonly casting: SpellCast | null
  readonly spells: readonly SpellSlot[]
  readonly notice: string | null
}

/** The slice of the trees the HUD reports on. */
export type TreeReadout = {
  readonly count: number
  readonly notice: string | null
}

/** The slice of the boats the HUD reports on. */
export type BoatReadout = {
  readonly count: number
  /** The player's selected boat, or -1. */
  readonly selected: number
  readonly notice: string | null
}

/** The slice of the match the HUD reports on. */
export type MatchReadout = {
  readonly playerTribe: number
  readonly outcome: MatchOutcome
  readonly opponents: readonly TribeReadout[]
  /** What winning takes, in a sentence. */
  readonly objective: string
}

/** The world being played, for the title line. */
export type WorldReadout = {
  readonly name: string
  readonly objective: string
  /** "World 2 of 4", or null outside the campaign. */
  readonly chapter: string | null
  readonly elapsedSeconds: number
  /** The world's briefing, shown under its title; null for none. */
  readonly briefing: string | null
}

/** The slice of the audio engine the HUD shows. */
export type AudioReadout = {
  readonly muted: boolean
  /** Master volume, 0..1. */
  readonly master: number
  readonly state: AudioState
}

/** What the HUD's sound controls do when the player uses them. */
export type AudioControls = {
  setMuted: (muted: boolean) => void
  setMasterVolume: (volume: number) => void
}

/** The mute button's label. Pure. */
export function audioLabel(audio: AudioReadout): string {
  if (audio.state === 'unsupported') {
    return 'no sound'
  }
  return audio.muted ? 'sound off' : 'sound on'
}

/** GPU time per pass from timestamp queries, averaged like the rest of the line. */
export type GpuPerf = {
  readonly totalMs: number
  readonly passes: readonly { readonly name: string; readonly ms: number }[]
}

/**
 * The GPU part of the perf line. Pure. `supported` false says so plainly
 * rather than leaving a gap; null timings with support means none came back
 * in this window yet.
 */
export function gpuLine(gpu: GpuPerf | null, supported: boolean): string {
  if (!supported) {
    return 'gpu n/a (no timestamp-query)'
  }
  if (!gpu) {
    return 'gpu —'
  }
  const parts = gpu.passes.filter((pass) => pass.ms > 0).map((pass) => `${pass.name} ${pass.ms.toFixed(2)}`)
  return `gpu ${gpu.totalMs.toFixed(2)}ms` + (parts.length > 0 ? ` (${parts.join(' · ')})` : '')
}

/**
 * Smoothed frame timing. `drawMs` is CPU time in `renderer.render`; `gpu` is
 * the GPU's own time, when the device can measure it.
 */
export type FramePerf = {
  readonly fps: number
  /**
   * Core time. On the main thread it is per frame; on a worker it is per fixed
   * step, measured there, and null while no step ran.
   */
  readonly simMs: number | null
  readonly simThread: 'main' | 'worker'
  /** Main-thread time swapping in the worker's latest step. */
  readonly syncMs: number
  readonly gameMs: number
  readonly drawMs: number
  readonly gpu: GpuPerf | null
  readonly gpuSupported: boolean
}

export type Hud = {
  setStatus: (message: string) => void
  /**
   * The loading screen over the whole page: a label and a bar. Null takes it
   * down. It fades in a moment late (CSS), so a start that takes no time never
   * flashes it.
   */
  setLoading: (loading: LoadingReadout | null) => void
  /**
   * Replaces the whole HUD with one message and a reload button, for a failure
   * the game cannot continue past. The HUD stays dead afterwards: the readouts
   * it was updating are gone.
   */
  showFatal: (message: string) => void
  setPerf: (perf: FramePerf) => void
  /** Connects the sound controls; until then they do nothing. */
  bindAudio: (controls: AudioControls) => void
  /** What the Worlds button does. */
  bindMenu: (open: () => void) => void
  setAudio: (audio: AudioReadout) => void
  setBrush: (brush: BrushReadout) => void
  setSimulation: (simulation: SimulationReadout) => void
  /** The lockstep match's line, or null to hide it. */
  setNet: (net: NetReadout | null) => void
  setFollowers: (followers: FollowerReadout) => void
  setHuts: (huts: HutReadout) => void
  setShaman: (shaman: ShamanReadout) => void
  setTrees: (trees: TreeReadout) => void
  setBoats: (boats: BoatReadout) => void
  setMatch: (match: MatchReadout) => void
  setWorld: (world: WorldReadout) => void
  /** Screen-space selection box, or null when there isn't one. */
  setSelectionBand: (band: DragRect | null) => void
}

/** "3 braves, 1 preacher": the roles with anyone in them, in Role order. */
export function roleMix(counts: readonly number[]): string {
  const parts: string[] = []
  ROLES.forEach((role, index) => {
    const count = counts[index] ?? 0
    if (count > 0) {
      parts.push(`${count} ${ROLE_NAMES[role][count === 1 ? 0 : 1]}`)
    }
  })
  return parts.join(', ')
}

/** The follower line: who is out, and what they are doing. Pure. */
export function followerLine(followers: FollowerReadout): string {
  let mix: string
  if (followers.roleCounts) {
    // Braves are the default; name them only once someone else is about.
    const others = followers.roleCounts.some((count, index) => index !== Role.brave && count > 0)
    mix = others ? ` (${roleMix(followers.roleCounts)})` : ''
  } else {
    mix =
      followers.warriorCount > 0
        ? ` (${followers.warriorCount} warrior${followers.warriorCount === 1 ? '' : 's'})`
        : ''
  }
  const chosen = followers.selectedRoleCounts ? roleMix(followers.selectedRoleCounts) : ''
  const selected =
    followers.selectedCount > 0 && chosen
      ? `${followers.selectedCount} selected: ${chosen}`
      : `${followers.selectedCount} selected`
  return `${followers.count} followers${mix} · ${selected} · ${followers.walkingCount} walking`
}

/** The HUD's population and build line. Pure, so it can be checked without a DOM. */
export function hutLine(huts: HutReadout): string {
  const head =
    `population ${huts.population} · ${huts.count} hut${huts.count === 1 ? '' : 's'}, ` +
    `${huts.housedCount} inside`
  const costOf = (kind: HutKind): number =>
    huts.costs?.[kind] ?? (kind === HutKind.training ? huts.trainingCost : huts.dwellingCost)
  if (huts.building) {
    const kind = huts.buildKind ?? HutKind.dwelling
    const cost = costOf(kind)
    const site = huts.ghost
      ? huts.ghost.site === HutSite.ok
        ? `click to build (${woodCost(cost)}; Shift keeps placing)`
        : siteProblem(huts.ghost.site, cost)
      : 'point at the ground'
    return `${head} · placing a ${kindName(kind)}: ${huts.notice ?? site}`
  }
  if (huts.notice) {
    return `${head} · ${huts.notice}`
  }
  const menu = BUILD_KEYS.filter(([, kind]) => huts.costs !== undefined || kind <= HutKind.training)
    .map(([code, kind]) => `${code.slice(3)} ${kindName(kind)} (${woodCost(costOf(kind))})`)
    .join(' · ')
  return `${head} · ${menu}`
}

/** The trees line. Pure. */
export function treeLine(trees: TreeReadout): string {
  const head = `${trees.count} tree${trees.count === 1 ? '' : 's'}`
  return trees.notice ? `${head} · ${trees.notice}` : `${head} · right-click one to chop it`
}

/**
 * The boats line, or empty while there are none: a boat yard (O) launches
 * them. Pure.
 */
export function boatLine(boats: BoatReadout): string {
  if (boats.notice) {
    return boats.notice
  }
  if (boats.count === 0) {
    return ''
  }
  const head = `${boats.count} boat${boats.count === 1 ? '' : 's'}`
  return boats.selected >= 0
    ? `${head} · right-click the sea to sail, a coast to land`
    : `${head} · click one to command it; right-click one to board the selected`
}

/** The shaman's line: mana, wood, and what she has to say. Pure. */
export function shamanLine(shaman: ShamanReadout): string {
  const head =
    `mana ${Math.floor(shaman.mana)}/${shaman.manaMax} ` +
    `(+${shaman.income.toFixed(0)}/s) · wood ${shaman.wood}`
  if (shaman.id < 0) {
    if (shaman.fallen) {
      return shaman.returnSteps >= 0
        ? `${head} · shaman has fallen — returning in ${shaman.returnSteps} steps`
        : `${head} · shaman has fallen`
    }
    return `${head} · ${shaman.notice ?? 'no shaman'}`
  }
  if (shaman.notice) {
    return `${head} · ${shaman.notice}`
  }
  if (shaman.casting) {
    return `${head} · casting ${SPELL_NAMES[shaman.casting.spell]}`
  }
  return `${head} · F finds her`
}

/** An opponent's line: how big it is, what it holds and what it is up to. Pure. */
export function opponentLine(tribe: TribeReadout): string {
  const head =
    `${tribe.name}${tribe.personality ? ` (${tribe.personality})` : ''}: ${tribe.population} people · ` +
    `mana ${Math.floor(tribe.mana)} (+${tribe.income.toFixed(0)}/s) · wood ${tribe.wood}`
  if (!tribe.shamanStanding) {
    return `${head} · shaman fallen`
  }
  return tribe.personality ? `${head} · ${AI_ACTION_TEXT[tribe.action] ?? 'thinking'}` : head
}

/** The title line: the world, what it takes, and the clock. Pure. */
export function worldLine(world: WorldReadout): string {
  return `${world.chapter ? `${world.chapter} · ` : ''}${world.name} — ${world.objective} · ${clock(world.elapsedSeconds)}`
}

/**
 * Who fell and what that means, once the match is over; null while it is on.
 * Pure.
 */
export function matchBanner(match: MatchReadout): string | null {
  const standing = match.opponents.filter((tribe) => tribe.shamanStanding)
  switch (match.outcome) {
    case 'won':
      return standing.length === 0
        ? `${match.opponents.length === 1 ? `${match.opponents[0]!.name}'s shaman has` : 'Every rival shaman has'} fallen — you win.`
        : 'You have done what this world asked — you win.'
    case 'lost': {
      const victor = standing.length === 1 ? `${standing[0]!.name} wins` : 'your rivals fight on'
      return `Your shaman has fallen — ${victor}. Your people take no more orders.`
    }
    case 'draw':
      return 'The last shamans fell together — nobody wins.'
    default:
      return null
  }
}

/**
 * The spell row: every spell's key, name and cost, how long one that has just
 * landed has left to recover, a cast under way, and — for the spell being
 * aimed — the go-ahead or why not. Pure.
 */
export function spellLine(shaman: ShamanReadout): string {
  const slots = shaman.spells.map((slot) => {
    if (slot.unlockAt < 0) {
      return `${slot.key} ${slot.name} —`
    }
    if (slot.unlockAt > 0) {
      return `${slot.key} ${slot.name} 🔒 at ${slot.unlockAt} people`
    }
    const label = `${slot.key} ${slot.name} ${slot.cost}`
    const resting = slot.cooldown > 0 ? ` (${Math.ceil(slot.cooldown)}s)` : ''
    if (slot.spell !== shaman.aiming) {
      return label + resting
    }
    const aim = shaman.preview
      ? spellProblem(slot.spell, shaman.preview.result, slot.cost)
      : 'point at the ground'
    const mark = shaman.preview && shaman.preview.result !== SpellResult.ok ? '✗' : '▸'
    return `${mark} ${label}${resting}: ${aim}`
  })
  const casting = shaman.casting
    ? `casting ${SPELL_NAMES[shaman.casting.spell]} ${Math.round(shaman.casting.progress * 100)}% · `
    : ''
  return `${casting}${slots.join(' · ')}`
}

/**
 * CSS pixels for a selection box over the canvas. NDC is y-up; the overlay is
 * y-down, and a drag can run in any direction so the corners are sorted.
 */
export function selectionBandLayout(
  startNdc: { x: number; y: number },
  currentNdc: { x: number; y: number },
  canvas: { left: number; top: number; width: number; height: number },
): { left: number; top: number; width: number; height: number } {
  const x0 = ((startNdc.x + 1) / 2) * canvas.width
  const y0 = ((1 - startNdc.y) / 2) * canvas.height
  const x1 = ((currentNdc.x + 1) / 2) * canvas.width
  const y1 = ((1 - currentNdc.y) / 2) * canvas.height
  return {
    left: canvas.left + Math.min(x0, x1),
    top: canvas.top + Math.min(y0, y1),
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0),
  }
}

/**
 * Puts `message` where the HUD was, with a button to start over. Built from
 * text nodes, never markup: the message can carry an error's own words.
 */
export function showFatal(root: HTMLElement, message: string): void {
  const panel = document.createElement('div')
  panel.className = 'fatal'
  panel.setAttribute('role', 'alert')

  const title = document.createElement('h1')
  title.className = 'title'
  title.textContent = '1inkulous'

  const text = document.createElement('p')
  text.className = 'fatal-message'
  text.textContent = message

  const reload = document.createElement('button')
  reload.type = 'button'
  reload.className = 'fatal-reload'
  reload.textContent = 'Reload'
  reload.addEventListener('click', () => location.reload())

  panel.append(title, text, reload)
  root.replaceChildren(panel)
  // A selection box left mid-drag would hang over the message.
  document.querySelector('#select-band')?.setAttribute('hidden', '')
}

export function createHud(): Hud {
  const root = document.querySelector<HTMLDivElement>('#hud')
  if (!root) {
    throw new Error('HUD root not found')
  }

  root.innerHTML = `
    <div class="loading" id="hud-loading" role="status" aria-live="polite">
      <h2 class="loading-title">1inkulous</h2>
      <p class="loading-label" id="hud-loading-label">Loading…</p>
      <div class="loading-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <div class="loading-fill" id="hud-loading-fill"></div>
      </div>
    </div>
    <div>
      <h1 class="title">1inkulous</h1>
      <p class="world" id="hud-world">—</p>
      <p class="briefing" id="hud-briefing" hidden></p>
      <p class="status" id="hud-status">Starting…</p>
      <div class="audio">
        <button type="button" class="audio-mute" id="hud-audio-mute" aria-pressed="false"
          title="Mute or unmute sound (K)">sound on</button>
        <input type="range" class="audio-volume" id="hud-audio-volume" min="0" max="100" step="1"
          value="80" aria-label="Master volume" title="Master volume" />
        <button type="button" class="audio-mute" id="hud-menu" title="The world menu (P)">worlds</button>
      </div>
    </div>
    <div>
      <p class="hint" id="hud-fps">— fps</p>
      <p class="hint" id="hud-brush">—</p>
      <p class="hint" id="hud-sim">—</p>
      <p class="net" id="hud-net" role="status" hidden></p>
      <p class="hint" id="hud-followers">—</p>
      <p class="hint" id="hud-huts">—</p>
      <p class="hint" id="hud-shaman">—</p>
      <p class="hint" id="hud-spells">—</p>
      <p class="hint" id="hud-trees">—</p>
      <p class="hint" id="hud-boats"></p>
      <div id="hud-opponents"></div>
      <p class="match-end" id="hud-match" role="status" hidden></p>
      <p class="hint">Right-drag to orbit · scroll to zoom · 1–4 cardinal views · 0 or middle-click resets</p>
      <p class="hint">Drag a box to select · Shift-drag adds · click ground clears · right-click sends them · Ctrl- or R-right-click attack-moves</p>
      <p class="hint">5 braves · 6 warriors · 7 preachers · 8 firewarriors: selects all of yours (Shift adds) · idle fighters take on enemies that come near, then go back</p>
      <p class="hint">Hold C to sculpt: left raises, right lowers, Shift-left flattens · wheel sizes the brush · [ ] strength</p>
      <p class="hint">B places a hut on a flat pad, T a training hut, Y a temple, U a fire hut, I a guard tower · water, uneven, and occupied ground refuse it · huts block walking</p>
      <p class="hint">Right-click a hut to send the selected braves inside, or with nobody selected to empty it · right-click a tree to chop it</p>
      <p class="hint">A brave sent into a training hut, with wood to spare, comes out a warrior · a temple makes a preacher · a fire hut a firewarrior</p>
      <p class="hint">Preachers talk enemy braves and warriors over to your side, if nobody strikes them first · firewarriors shoot from range · a warrior or firewarrior sent into a guard tower shoots from it</p>
      <p class="hint">F finds the shaman · L aims a Land Bridge: click across water from her, or drag shore to shore</p>
      <p class="hint">Rival tribes play themselves: kill their shamans to win, and keep yours alive · warriors are the way to do it</p>
      <p class="hint">P opens the world menu: the campaign, a random world, a world file, and the editor</p>
      <p class="hint">K mutes sound · the slider sets its volume (remembered between visits)</p>
      <p class="hint">N turns the day: the sun stops following the camera and the night side goes dark · N again brings it back</p>
      <p class="hint">X Blast raises a hill and throws people off it · V Flatten levels a hut pad · M Swamp sinks the ground · G Lightning strikes one follower · a cast takes a moment: move her or cast again to cancel</p>
    </div>
  `

  const loadingEl = root.querySelector<HTMLDivElement>('#hud-loading')
  const loadingLabelEl = root.querySelector<HTMLParagraphElement>('#hud-loading-label')
  const loadingFillEl = root.querySelector<HTMLDivElement>('#hud-loading-fill')
  const loadingBarEl = root.querySelector<HTMLDivElement>('.loading-bar')
  const statusEl = root.querySelector<HTMLParagraphElement>('#hud-status')
  const muteEl = root.querySelector<HTMLButtonElement>('#hud-audio-mute')
  const volumeEl = root.querySelector<HTMLInputElement>('#hud-audio-volume')
  const fpsEl = root.querySelector<HTMLParagraphElement>('#hud-fps')
  const brushEl = root.querySelector<HTMLParagraphElement>('#hud-brush')
  const simEl = root.querySelector<HTMLParagraphElement>('#hud-sim')
  const netEl = root.querySelector<HTMLParagraphElement>('#hud-net')
  const followersEl = root.querySelector<HTMLParagraphElement>('#hud-followers')
  const hutsEl = root.querySelector<HTMLParagraphElement>('#hud-huts')
  const shamanEl = root.querySelector<HTMLParagraphElement>('#hud-shaman')
  const spellsEl = root.querySelector<HTMLParagraphElement>('#hud-spells')
  const treesEl = root.querySelector<HTMLParagraphElement>('#hud-trees')
  const boatsEl = root.querySelector<HTMLParagraphElement>('#hud-boats')
  const opponentsEl = root.querySelector<HTMLDivElement>('#hud-opponents')
  const worldEl = root.querySelector<HTMLParagraphElement>('#hud-world')
  const briefingEl = root.querySelector<HTMLParagraphElement>('#hud-briefing')
  const opponentLines: HTMLParagraphElement[] = []
  const matchEl = root.querySelector<HTMLParagraphElement>('#hud-match')
  const bandEl = document.querySelector<HTMLDivElement>('#select-band')
  const canvasEl = document.querySelector<HTMLCanvasElement>('#game-canvas')

  // The sound controls act through whatever `bindAudio` was given, on what
  // `setAudio` last showed.
  let audioControls: AudioControls | null = null
  let shownMuted = false
  let shownAudio = ''
  muteEl?.addEventListener('click', () => {
    audioControls?.setMuted(!shownMuted)
    // A focused button would take Space and Enter from the game.
    muteEl.blur()
  })
  volumeEl?.addEventListener('input', () => {
    audioControls?.setMasterVolume(Number(volumeEl.value) / 100)
  })
  volumeEl?.addEventListener('change', () => volumeEl.blur())

  const menuEl = root.querySelector<HTMLButtonElement>('#hud-menu')
  let openMenu: (() => void) | null = null
  menuEl?.addEventListener('click', () => {
    menuEl.blur()
    openMenu?.()
  })

  return {
    bindAudio(controls: AudioControls) {
      audioControls = controls
    },
    bindMenu(open: () => void) {
      openMenu = open
    },
    setAudio(audio: AudioReadout) {
      shownMuted = audio.muted
      // Called every frame: touch the page only when something changed.
      const shown = `${audioLabel(audio)}|${audio.muted}|${audio.state === 'unsupported'}`
      if (muteEl && shown !== shownAudio) {
        shownAudio = shown
        muteEl.textContent = audioLabel(audio)
        muteEl.setAttribute('aria-pressed', String(audio.muted))
        muteEl.disabled = audio.state === 'unsupported'
      }
      // Not while it is being dragged: the slider is the source of truth then.
      if (volumeEl && document.activeElement !== volumeEl) {
        const value = String(Math.round(clampFraction(audio.master) * 100))
        if (volumeEl.value !== value) {
          volumeEl.value = value
        }
      }
    },
    setStatus(message: string) {
      if (statusEl) {
        statusEl.textContent = message
      }
    },
    setLoading(loading: LoadingReadout | null) {
      if (!loadingEl) {
        return
      }
      if (loading === null) {
        // Removed, not hidden: once the game is up there is nothing to come back to.
        loadingEl.remove()
        return
      }
      if (loadingLabelEl) {
        loadingLabelEl.textContent = loadingText(loading)
      }
      if (loadingFillEl) {
        loadingFillEl.style.width = `${clampFraction(loading.fraction) * 100}%`
      }
      loadingBarEl?.setAttribute('aria-valuenow', String(loadingPercent(loading.fraction)))
    },
    showFatal(message: string) {
      showFatal(root, message)
    },
    setPerf(perf: FramePerf) {
      if (fpsEl) {
        fpsEl.textContent =
          `${perf.fps.toFixed(0)} fps · ` +
          (perf.simThread === 'worker'
            ? `sim ${perf.simMs === null ? '—' : perf.simMs.toFixed(2)}ms/step (worker) · ` +
              `sync ${perf.syncMs.toFixed(2)}ms · `
            : `sim ${(perf.simMs ?? 0).toFixed(2)}ms · `) +
          `game ${perf.gameMs.toFixed(2)}ms · draw ${perf.drawMs.toFixed(2)}ms · ` +
          gpuLine(perf.gpu, perf.gpuSupported)
      }
    },
    setBrush(brush: BrushReadout) {
      if (!brushEl) {
        return
      }
      const degrees = ((brush.brushRadius * 180) / Math.PI).toFixed(1)
      brushEl.textContent = brush.armed
        ? `brush ${degrees}° · strength ${brush.brushStrength.toFixed(3)}/s`
        : `brush ${degrees}° (hold C)`
    },
    setSimulation(simulation: SimulationReadout) {
      if (simEl) {
        simEl.textContent =
          `core ${simulation.version} · ${simulation.stepCount} steps · ` +
          `${(simulation.elapsedMs / 1000).toFixed(1)}s simulated`
      }
    },
    setNet(net: NetReadout | null) {
      if (netEl) {
        netEl.hidden = net === null
        netEl.classList.toggle('waiting', net !== null && net.waitingFor.length > 0)
        const line = net === null ? '' : netLine(net)
        if (netEl.textContent !== line) netEl.textContent = line
      }
    },
    setFollowers(followers: FollowerReadout) {
      if (followersEl) {
        followersEl.textContent = followerLine(followers)
      }
    },
    setHuts(huts: HutReadout) {
      if (hutsEl) {
        hutsEl.textContent = hutLine(huts)
      }
    },
    setShaman(shaman: ShamanReadout) {
      if (shamanEl) {
        shamanEl.textContent = shamanLine(shaman)
      }
      if (spellsEl) {
        spellsEl.textContent = spellLine(shaman)
        // Red while the spell being aimed would be refused, like the ghost disc.
        spellsEl.classList.toggle(
          'refused',
          shaman.preview !== null && shaman.preview.result !== SpellResult.ok,
        )
      }
    },
    setBoats(boats: BoatReadout) {
      if (boatsEl) {
        boatsEl.textContent = boatLine(boats)
      }
    },
    setTrees(trees: TreeReadout) {
      if (treesEl) {
        treesEl.textContent = treeLine(trees)
      }
    },
    setWorld(world: WorldReadout) {
      if (worldEl) {
        const text = worldLine(world)
        if (worldEl.textContent !== text) {
          worldEl.textContent = text
        }
      }
      if (briefingEl && briefingEl.textContent !== (world.briefing ?? '')) {
        briefingEl.textContent = world.briefing ?? ''
        briefingEl.hidden = world.briefing === null
      }
    },
    setMatch(match: MatchReadout) {
      if (opponentsEl) {
        while (opponentLines.length < match.opponents.length) {
          const line = document.createElement('p')
          line.className = 'hint'
          opponentsEl.append(line)
          opponentLines.push(line)
        }
        opponentLines.forEach((line, i) => {
          const tribe = match.opponents[i]
          line.hidden = tribe === undefined
          line.textContent = tribe ? opponentLine(tribe) : ''
        })
      }
      if (matchEl) {
        const banner = matchBanner(match)
        matchEl.hidden = banner === null
        matchEl.textContent = banner ?? ''
        matchEl.classList.toggle('lost', match.outcome === 'lost')
      }
    },
    setSelectionBand(band: DragRect | null) {
      if (!bandEl) {
        return
      }
      if (!band || !canvasEl) {
        bandEl.hidden = true
        return
      }
      const bounds = canvasEl.getBoundingClientRect()
      const box = selectionBandLayout(band.startNdc, band.currentNdc, bounds)
      bandEl.hidden = false
      bandEl.style.left = `${box.left}px`
      bandEl.style.top = `${box.top}px`
      bandEl.style.width = `${box.width}px`
      bandEl.style.height = `${box.height}px`
    },
  }
}
