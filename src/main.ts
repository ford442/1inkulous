import './style.css'
import { fetchAssetIndex } from './assets/index'
import { createGameAssets } from './assets/manager'
import { createAudioEngine } from './audio/engine'
import { soundForEvent } from './audio/events'
import { SOUND_SAMPLE_KEYS } from './audio/sounds'
import { listenerPoseFromView } from './audio/spatial'
import { bootRenderer, loadTerrainTextures, moveCoreToWorker } from './app/boot'
import { parseFlags, worldQuery, type Flags } from './app/flags'
import { createSaves, readOrigin, saveLabel, type Saves, type WorldOrigin } from './app/saves'
import { deviceLossMessage, WebGpuUnavailableError } from './engine/webgpu'
import { createGame, type Game } from './game/game'
import { createHud, matchBanner, showFatal, type Hud } from './ui/hud'
import { createStartupProgress } from './ui/loading'
import { createMenu, type Menu, type SaveActions } from './ui/menu'
import type { AgreedMatch, WorldRef } from './net/lobby'
import { createInput } from './input/input'
import { createSimulationHandle, type SimulationHandle } from './sim/handle'
import { encodeReplay } from './sim/replay'
import type { SavedGame } from './sim/save'
import { openSaveStore } from './sim/saveStore'
import { createSimulation, type SimulationClient } from './sim/simulation'
import {
  fetchCatalog,
  fetchWorld,
  loadDraft,
  loadProgress,
  nextWorld,
  recordWin,
  saveDraft,
  standings,
  worldAfter,
  type Catalog,
  type Progress,
} from './world/campaign'
import { stringifyScenario } from './world/format'
import { readScenario, type Scenario } from './world/schema'
import { skirmishWorld } from './world/skirmish'
import { CANVAS_ASPECT } from './viewport'

/** How long a world's briefing stays under its title once the match is on. */
const BRIEFING_MS = 30_000

/** A world, and where it came from. */
type WorldChoice = WorldOrigin & { readonly scenario: Scenario }

/**
 * The world this page plays: `?draft` the editor's play-test, `?random=<seed>`
 * a world drawn from a seed, `?world=<id>` a shipped world, and with none of
 * them the campaign's next world.
 */
async function chooseWorld(flags: Flags, catalog: Catalog | null, progress: Progress): Promise<WorldChoice> {
  if (flags.draft) {
    const draft = loadDraft()
    if (draft) {
      return { scenario: draft, ref: null, campaignId: null, fromEditor: true }
    }
    console.warn('[world] no draft from the editor in this tab; playing the campaign instead')
  }
  if (flags.random !== null) {
    return { scenario: skirmishWorld(flags.random), ref: { random: flags.random }, campaignId: null, fromEditor: false }
  }
  const id = flags.world ?? (catalog ? nextWorld(catalog, progress) : null)
  if (id === null) {
    throw new Error('There is no world to play: worlds/index.json could not be read.')
  }
  const inCampaign = catalog?.campaign.worlds.some((world) => world.id === id) ?? false
  return { scenario: await fetchWorld(id), ref: { world: id }, campaignId: inCampaign ? id : null, fromEditor: false }
}

/**
 * `?load=<slot>`: the saved match to pick up. Null without the flag, or when
 * the save is gone — an autosave goes when its match ends, and the page may
 * be reloaded after that. One that is there but cannot be read is an error.
 */
async function savedMatch(flags: Flags): Promise<SavedGame | null> {
  if (flags.load === null) {
    return null
  }
  const saved = await (await openSaveStore()).load(flags.load)
  if (!saved) {
    console.warn('[saves] that save is no longer there; playing the campaign instead')
  }
  return saved
}

/** A world another page names, built from this page's own files. */
function loadWorld(ref: WorldRef): Promise<Scenario> {
  return 'world' in ref ? fetchWorld(ref.world) : Promise.resolve(skirmishWorld(ref.random))
}

/**
 * `?host` makes a room for the world this page would play, `?join[=CODE]`
 * joins one; either waits in the lobby until the match is agreed. `?rejoin=
 * CODE` goes back to one this tab was in. Null when there is no lobby, or the
 * player walked out of it to play alone.
 */
async function lobbyFor(
  flags: Flags,
  core: string,
  offer: () => Promise<{ world: WorldRef; scenario: Scenario; seed: number }>,
): Promise<AgreedMatch | null> {
  const hosting = flags.host
  if (!hosting && !flags.join && flags.rejoin === null) {
    return null
  }
  // Loaded only here: single player never downloads the lobby or WebRTC.
  const { enterLobby, rejoinMatch } = await import('./net/play')
  const agreed =
    flags.rejoin !== null
      ? await rejoinMatch({ room: flags.rejoin, core, load: loadWorld })
      : await enterLobby({
          core,
          load: loadWorld,
          offer: hosting ? await offer() : null,
          code: hosting ? null : (flags.join?.code ?? null),
        })
  if (!agreed) {
    // Alone, then: the same world without the lobby, or the campaign.
    const rest = Object.fromEntries([...new URLSearchParams(location.search)].filter(([key]) => !['host', 'join', 'rejoin'].includes(key)))
    goTo(rest)
    await new Promise(() => {})
  }
  return agreed
}

/** The flags that name a world. */
function worldFlags(ref: WorldRef): Record<string, string> {
  return 'world' in ref ? { world: ref.world } : { random: String(ref.random) }
}

/** Goes to another world: a navigation, because a page builds one world. */
function goTo(query: Record<string, string>) {
  location.search = worldQuery(query, location.search)
}

async function main() {
  const found = document.querySelector<HTMLCanvasElement>('#game-canvas')
  if (!found) {
    throw new Error('Game canvas not found')
  }
  // Aliased so the hoisted frame() below sees a non-nullable type.
  const canvas = found

  const hud = createHud()
  // Four stages, in order: the core, the world, the assets, the renderer.
  const startup = createStartupProgress(4, hud.setLoading)
  startup.stage(0, 'Starting the simulation core')

  // Fetching starts now and runs alongside the core and the world; it is
  // waited for just before the renderer, which is the first to need a model.
  const assets = createGameAssets({ index: await fetchAssetIndex() })
  const booting = assets.loadGroup('boot')
  // Reported where it is awaited below; this only keeps it from being unhandled
  // while the core starts.
  booting.catch(() => {})

  const input = createInput(canvas)
  // Report the core as soon as it is up, so a later renderer failure cannot
  // hide whether the WASM boundary came alive. The game is built on top of it:
  // followers and the graph they walk live inside the core.
  const core = await createSimulation()
  // The world is built here, on the in-process core, with every command it
  // takes recorded; the worker then replays them and takes over.
  const handle = createSimulationHandle(core)
  const simulation = handle.simulation
  console.info(
    `[core] simulation core ${simulation.version}, ${simulation.stepMs}ms fixed step`,
  )
  hud.setStatus(`core ${simulation.version} loaded — building the world…`)
  startup.stage(1, 'Building the world')

  // The world: a scenario file, from the campaign, the URL or the editor.
  const flags = parseFlags(location.search)
  const catalog = await fetchCatalog().catch((error: unknown) => {
    console.warn('[world] the world catalogue would not load', error)
    return null
  })
  let progress: Progress = catalog ? loadProgress(catalog) : { won: [] }
  // `?seed=` replays a match's start; with its replay, the whole of it.
  const seed = flags.seed
  // A match between people first agrees on its world in the lobby.
  const multiplayer = await lobbyFor(flags, simulation.version, async () => {
    const offered = await chooseWorld(flags, catalog, progress)
    if (!offered.ref) {
      throw new Error('The editor\'s draft cannot be played with others: save it as a world first.')
    }
    return { world: offered.ref, scenario: offered.scenario, seed: seed ?? offered.scenario.seed }
  })
  // A save brings its own world, as it was when the match began.
  const saved = multiplayer ? null : await savedMatch(flags)
  // Reloading a match's page goes back to the match; once that is over, to
  // where the page was opened, or its world when it was opened to come back.
  const openedOn = multiplayer?.returning
    ? `?${worldQuery(worldFlags(multiplayer.plan.world), location.search)}`
    : location.search
  const place = multiplayer ? (await import('./net/play')).keepPlace(multiplayer) : null
  const choice: WorldChoice = multiplayer
    ? { scenario: multiplayer.scenario, ref: multiplayer.plan.world, campaignId: null, fromEditor: false }
    : saved
      ? { scenario: readScenario(saved.scenario, 'the saved match'), ...readOrigin(saved.origin) }
      : await chooseWorld(flags, catalog, progress)
  const editing = !multiplayer && !saved && flags.editor
  const scenario = multiplayer
    ? { ...choice.scenario, seed: multiplayer.plan.seed }
    : saved || seed === null ? choice.scenario : { ...choice.scenario, seed }
  console.info(`[world] ${scenario.name} (${scenario.id}), match seed ${scenario.seed}`)
  const game = createGame(simulation, {
    scenario,
    mode: editing ? 'edit' : 'play',
    // From here on it is the match: a new one, or the saved one put back.
    ...(editing ? {} : { built: () => handle.begin(saved?.match) }),
    ...(multiplayer
      ? { players: { local: multiplayer.plan.tribes[multiplayer.self]!, humans: multiplayer.plan.tribes } }
      : {}),
  })
  exposeReplay(handle)
  // The editor keeps the core here: it reads the world back synchronously,
  // and nothing runs on the clock while a world is being made.
  const worker = editing ? null : await moveCoreToWorker(handle, multiplayer, flags, game.match.playerTribe)
  const live: SimulationClient = handle.current
  if (multiplayer?.returning) {
    // The match was sent, not played: all that led up to it is not news.
    game.resync()
  }
  hud.setStatus(
    worker
      ? `core ${simulation.version} on a worker (${worker.transport} snapshots)`
      : `core ${simulation.version} on the main thread`,
  )
  hud.setStatus(`core ${simulation.version} · ${scenario.name} — starting renderer…`)
  // The match's own clock: who is late, who left, and whether it can go on.
  const net =
    multiplayer && worker
      ? (await import('./net/play')).watchMatch(multiplayer, worker, scenario, {
          saveReplay: () => void saveReplay(handle),
          rejoin: () => location.reload(),
          leave: () => {
            place?.forget()
            goTo({})
          },
        })
      : null

  startup.stage(2, 'Loading assets', assets.progress.fraction)
  const stopWatching = assets.onProgress((progress) =>
    startup.stage(2, 'Loading assets', progress.fraction),
  )
  await booting
  stopWatching()

  startup.stage(3, 'Starting the renderer')
  const renderer = await bootRenderer(canvas, game, assets, flags)
  startup.finish()

  // The editor, loaded only when it is asked for: a play-through never
  // downloads it.
  const editor = editing
    ? (await import('./editor/editor')).createEditor({ game, simulation: handle.simulation, hud, goTo })
    : null
  const saves = createSaves({
    handle,
    scenario,
    origin: { ref: choice.ref, campaignId: choice.campaignId, fromEditor: choice.fromEditor },
    from: saved && flags.load !== null ? { slot: flags.load, elapsedMs: saved.match.step * saved.match.stepMs } : null,
    autosave: !multiplayer && !editing,
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saves.hidden()
  })
  let ended = false
  const saving = (): SaveActions => saveActions(saves, !multiplayer && !editing && !ended)
  const menu = createMenu()
  let paused = false
  const setPaused = (next: boolean) => {
    // A match between people runs on whatever one page's menu is doing.
    if (multiplayer) {
      return
    }
    if (next !== paused) {
      paused = next
      if (worker) {
        if (paused) worker.pause()
        else worker.resume()
      }
    }
  }
  const openMenu = () => {
    setPaused(true)
    showWorldMenu(menu, catalog, progress, scenario, choice.ref, {
      saves: saving(),
      close: () => {
        menu.hide()
        setPaused(false)
      },
    })
  }
  hud.bindMenu(openMenu)

  // Sound. It stays locked until the first click or key (browsers insist), and
  // plays synthesised voices unless a recorded sample is present and decoded.
  // Recorded files are fetched now, in the background, so they are ready by the
  // time anything makes a sound; none of them is required.
  const audio = createAudioEngine({
    planetRadius: game.planet.radius,
    loadSample: (id) => assets.load(SOUND_SAMPLE_KEYS[id]),
    loadMusic: () => assets.load('audio.music'),
  })
  audio.attach(window, document)
  hud.bindAudio({
    setMuted: (muted) => {
      audio.setMuted(muted)
      audio.play('click')
    },
    setMasterVolume: (volume) => audio.setVolume('master', volume),
  })
  void assets.loadGroup('deferred').catch((error: unknown) => {
    console.warn('[assets] background assets did not all load', error)
  })
  loadTerrainTextures(renderer, assets, flags)
  hud.setStatus(`${renderer.statusMessage} · core ${simulation.version}`)

  // One way out of the frame loop, whatever the reason: the loop stops, the
  // HUD says why and offers a reload. Without it a failure either spins an
  // exception every frame or freezes the picture with nothing on screen.
  let running = true
  let frameHandle = 0
  function halt(message: string) {
    if (!running) {
      return
    }
    running = false
    cancelAnimationFrame(frameHandle)
    worker?.dispose()
    multiplayer?.leave()
    hud.showFatal(message)
  }
  // Attached straight away, so a loss during the first frames is not missed.
  void renderer.lost.then((loss) => halt(deviceLossMessage(loss)))

  let lastTime = performance.now()
  // Average over half a second so the HUD is readable rather than twitching
  // with every vsync hiccup.
  const PERF_WINDOW_MS = 500
  let perfWindowStart = lastTime
  let perfFrames = 0
  let perfSimMs = 0
  let perfSyncMs = 0
  let perfGameMs = 0
  let perfDrawMs = 0

  function frame(now: number) {
    if (!running) {
      return
    }
    try {
      const deltaMs = now - lastTime
      lastTime = now

      // Simulation first. In-process, the C++ core consumes whole fixed steps
      // here; on a worker it keeps its own clock, and this only swaps in the
      // latest step it finished. Rendering then draws whatever that left behind.
      // A world in the editor, or behind the menu, stands still.
      let mark = performance.now()
      if (!editor && !paused) {
        live.tick(deltaMs)
      }
      const tickMs = performance.now() - mark

      mark = performance.now()
      const snapshot = input.snapshot()
      if (snapshot.pressed.has('KeyP') && !editor) {
        if (menu.open) {
          menu.hide()
          setPaused(false)
        } else {
          openMenu()
        }
      }
      if (editor) {
        editor.update(deltaMs, snapshot, CANVAS_ASPECT)
      } else if (!paused) {
        game.update(deltaMs, snapshot, CANVAS_ASPECT)
      }
      const gameMs = performance.now() - mark

      // Sound follows the camera and what the world just did.
      if (snapshot.pressed.has('KeyK')) {
        audio.toggleMuted()
      }
      audio.setListener(listenerPoseFromView(game.camera.viewMatrix, game.camera.eye))
      for (const event of game.takeEvents()) {
        const request = soundForEvent(event)
        if (request) {
          audio.play(request.sound, request.at, request.options)
        }
      }

      mark = performance.now()
      renderer.render(game)
      const drawMs = performance.now() - mark

      perfFrames += 1
      if (worker) {
        perfSyncMs += tickMs
      } else {
        perfSimMs += tickMs
      }
      perfGameMs += gameMs
      perfDrawMs += drawMs
      const windowMs = now - perfWindowStart
      if (windowMs >= PERF_WINDOW_MS && perfFrames > 0) {
        hud.setPerf({
          fps: (perfFrames * 1000) / windowMs,
          simMs: worker ? worker.takeSimMsPerStep() : perfSimMs / perfFrames,
          simThread: worker ? 'worker' : 'main',
          syncMs: perfSyncMs / perfFrames,
          gameMs: perfGameMs / perfFrames,
          drawMs: perfDrawMs / perfFrames,
          gpu: renderer.takeGpuTimings(),
          gpuSupported: renderer.gpuTimingSupported,
        })
        perfWindowStart = now
        perfFrames = 0
        perfSimMs = 0
        perfSyncMs = 0
        perfGameMs = 0
        perfDrawMs = 0
      }

      hud.setAudio({ muted: audio.settings.muted, master: audio.settings.master, state: audio.state })
      hud.setBrush(game.sculptor)
      hud.setSimulation(live)
      if (net) {
        hud.setNet(net.update(menu))
      }
      hud.setFollowers(game.followers)
      hud.setHuts(game.huts)
      hud.setShaman(game.shaman)
      hud.setTrees(game.trees)
      hud.setBoats(game.boats)
      hud.setSelectionBand(game.followers.selectionBand)
      hud.setMatch(game.match)
      hud.setWorld({
        name: scenario.name,
        objective: editor ? 'editing' : game.match.objective,
        chapter: choice.campaignId && catalog ? chapterOf(catalog, choice.campaignId) : null,
        elapsedSeconds: live.elapsedMs / 1000,
        // For the first half minute, and while the world is being made.
        briefing: editor || live.elapsedMs < BRIEFING_MS ? (scenario.description ?? null) : null,
      })
      if (!editor && !ended && game.match.outcome !== 'playing') {
        ended = true
        void saves.finish()
        if (place) {
          place.forget()
          history.replaceState(null, '', openedOn || location.pathname)
        }
        progress = endMatch(menu, game, hud, { catalog, progress, choice, scenario, saves: saving() })
      }
      saves.tick(live.elapsedMs)

      input.endFrame()
    } catch (error) {
      console.error(error)
      halt(`The game stopped after an unexpected error: ${String(error)}`)
      return
    }
    frameHandle = requestAnimationFrame(frame)
  }

  frameHandle = requestAnimationFrame(frame)
}

function chapterOf(catalog: Catalog, id: string): string | null {
  const at = catalog.campaign.worlds.findIndex((world) => world.id === id)
  return at < 0 ? null : `${catalog.campaign.name} ${at + 1}/${catalog.campaign.worlds.length}`
}

/** The world menu: the campaign as far as it is open, a random world, a file, the editor. */
function showWorldMenu(
  menu: Menu,
  catalog: Catalog | null,
  progress: Progress,
  current: Scenario,
  ref: WorldRef | null,
  actions: { saves: SaveActions; close: () => void },
) {
  menu.showWorlds(
    {
      campaign: catalog?.campaign.name ?? 'Worlds',
      worlds: catalog
        ? standings(catalog, progress).map((world) => ({ ...world, name: worldName(world.id) }))
        : [],
      current: current.id,
    },
    {
      play: (id) => goTo({ world: id }),
      // A seed from the clock is fine here: it only picks which world to
      // build, and the world it names is then the same everywhere.
      random: () => goTo({ random: String(Date.now() % 1_000_000) }),
      editor: () => {
        saveDraft(stringifyScenario(current))
        goTo({ editor: '', draft: '' })
      },
      open: (file) => {
        void file.text().then((text) => {
          try {
            saveDraft(stringifyScenario(readScenario(text, file.name)))
            goTo({ draft: '' })
          } catch (error) {
            alert(String(error instanceof Error ? error.message : error))
          }
        })
      },
      host: ref
        ? () => goTo({ host: '', ...worldFlags(ref) })
        : null,
      join: () => goTo({ join: '' }),
      saves: actions.saves,
      close: actions.close,
    },
  )
}

/** What the menu can do with saves; `playing` when there is a match here to save. */
function saveActions(saves: Saves, playing: boolean): SaveActions {
  const line = (save: Parameters<typeof saveLabel>[0]) => ({ slot: save.slot, label: saveLabel(save) })
  return {
    save: playing ? async () => `Saved: ${saveLabel(await saves.save())}` : null,
    latest: async () => {
      const latest = await saves.latest()
      return latest ? line(latest) : null
    },
    list: async () => (await saves.list()).map(line),
    // Read here first, so that a damaged one is said so in the menu and the match goes on.
    load: async (slot) => {
      const save = await saves.load(slot)
      readScenario(save.scenario, 'the saved match')
      goTo({ load: slot })
    },
    remove: saves.remove,
  }
}

/** Starts the same world over from its beginning, seed and all, wherever this page's match came from. */
function playAgain(choice: WorldChoice, scenario: Scenario) {
  if (parseFlags(location.search).load === null) {
    location.reload()
  } else if (choice.ref) {
    goTo({ ...worldFlags(choice.ref), seed: String(scenario.seed) })
  } else {
    saveDraft(stringifyScenario(scenario))
    goTo({ draft: '' })
  }
}

/** A campaign id as a title until its file is read: "the-narrows" is "The Narrows". */
function worldName(id: string): string {
  return id.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

/** The match has ended: keep a campaign win and offer what comes next. */
function endMatch(
  menu: Menu,
  game: Game,
  hud: Hud,
  context: { catalog: Catalog | null; progress: Progress; choice: WorldChoice; scenario: Scenario; saves: SaveActions },
): Progress {
  const { catalog, choice, scenario } = context
  const outcome = game.match.outcome
  if (outcome === 'playing') {
    return context.progress
  }
  let progress = context.progress
  const won = outcome === 'won'
  if (won && catalog && choice.campaignId) {
    progress = recordWin(catalog, progress, choice.campaignId)
  }
  const nextId = won && catalog && choice.campaignId ? worldAfter(catalog, choice.campaignId) : null
  hud.setStatus(`${scenario.name}: ${outcome}`)
  menu.showEnd(
    {
      outcome,
      world: scenario.name,
      banner: matchBanner(game.match) ?? '',
      next: nextId ? { id: nextId, name: worldName(nextId) } : null,
      fromEditor: choice.fromEditor,
    },
    {
      next: (id) => goTo({ world: id }),
      again: () => playAgain(choice, scenario),
      menu: () =>
        showWorldMenu(menu, catalog, progress, scenario, choice.ref, {
          saves: context.saves,
          close: () => menu.hide(),
        }),
      editor: () => goTo({ editor: '', draft: '' }),
    },
  )
  return progress
}

/**
 * `__1inkulous.saveReplay()` in the console downloads the match so far: its
 * seed, the core's version and every command on the step it landed. What a
 * bug report attaches; `npm run test:replay -- <file>` plays one back.
 */
function exposeReplay(handle: SimulationHandle) {
  Object.assign(globalThis, {
    __1inkulous: { saveReplay: () => saveReplay(handle), exportReplay: handle.exportReplay },
  })
}

/** Downloads the match so far as a replay file. */
async function saveReplay(handle: SimulationHandle) {
  const replay = await handle.exportReplay()
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([encodeReplay(replay)], { type: 'application/json' }))
  link.download = `1inkulous-seed${replay.seed}-step${replay.final.step}.replay.json`
  link.click()
  // Not straight away: some browsers drop a download whose URL is revoked under it.
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
  return { seed: replay.seed, step: replay.final.step, hash: replay.final.hash.toString(16) }
}

main().catch((error: unknown) => {
  console.error(error)
  // WebGpuUnavailableError's message is already a sentence for the player;
  // anything else is a bug, shown as it came.
  const message =
    error instanceof WebGpuUnavailableError
      ? error.message
      : `The game failed to start: ${String(error)}`
  const root = document.querySelector<HTMLElement>('#hud')
  if (root) {
    showFatal(root, message)
  }
})
