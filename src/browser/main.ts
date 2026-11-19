// The page: picks the locale, loads the client's GlueXML of that locale through the gateway and runs
// it like the engine does, drawing every frame. When a character enters the world, GlueXML is torn
// down and the client's FrameXML is started in a fresh Lua state, as the native client does.

import { idleInput, type InputState, type VideoCaps } from "../client/CommonApi.ts";
import { CharacterTables } from "../data/CharacterTables.ts";
import { WorldTables } from "../data/WorldTables.ts";
import { CVars } from "../glue/CVars.ts";
import { installGlueApi } from "../glue/GlueApi.ts";
import { GlueSession } from "../glue/GlueSession.ts";
import { isClientLocale, type ClientLocale } from "../locale/ClientLocale.ts";
import { WebSocketByteStream } from "../net/ByteStream.ts";
import { decodeBlp } from "../render/Blp.ts";
import { Input } from "../render/Input.ts";
import { Fonts, TextRenderer } from "../render/Text.ts";
import { UiRenderer } from "../render/UiRenderer.ts";
import { createInterface } from "../ui/Interface.ts";
import { Layout } from "../ui/Layout.ts";
import { FontString, Frame, Texture, type Region } from "../ui/objects.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import { installWorldApi, worldStart } from "../world/WorldApi.ts";
import type { EngineTables } from "../gateway/EngineTables.ts";
import type { SpellRecord } from "../gateway/SpellRecords.ts";
import type { ItemRecord } from "../gateway/ItemRecords.ts";
import type { WorldClient } from "../world/WorldClient.ts";
import { AddOns, type AddOnEntry } from "../world/AddOns.ts";
import { Bindings } from "../world/Bindings.ts";

const LOCALE_KEY = "wotlk-web.locale";

/** What the page's WebGL2 context offers, in the terms of the client's video options. */
function videoCaps(canvas: HTMLCanvasElement): VideoCaps {
  const gl = canvas.getContext("webgl2");
  const anisotropy = gl?.getExtension("EXT_texture_filter_anisotropic");
  return {
    anisotropic: Boolean(anisotropy),
    pixelShaders: Boolean(gl),
    vertexShaders: Boolean(gl),
    trilinear: Boolean(gl),
    // The browser composes the page; there is no swap chain to choose.
    tripleBuffering: false,
    maxAnisotropy: anisotropy ? Number(gl!.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 1,
    // The pointer is the system's (CSS) cursor.
    hardwareCursor: true,
  };
}
const gateway = import.meta.env.VITE_GATEWAY_ORIGIN;
const status = document.getElementById("status")!;

function show(message: string): void {
  status.textContent = message;
  status.hidden = false;
}

/** The locale: the URL (`?locale=deDE`) or the last choice; otherwise the player picks one. */
function chosenLocale(): ClientLocale | undefined {
  const fromUrl = new URLSearchParams(location.search).get("locale");
  if (isClientLocale(fromUrl)) return fromUrl;
  let saved: string | null = null;
  try { saved = localStorage.getItem(LOCALE_KEY); } catch { /* storage blocked */ }
  return isClientLocale(saved) ? saved : undefined;
}

function chooseLocale(): void {
  const chooser = document.getElementById("locale-chooser")!;
  chooser.hidden = false;
  for (const button of chooser.querySelectorAll<HTMLButtonElement>("button[data-locale]")) {
    button.addEventListener("click", () => {
      try { localStorage.setItem(LOCALE_KEY, button.dataset["locale"]!); } catch { /* the URL still works */ }
      location.search = `?locale=${button.dataset["locale"]}`;
    });
  }
}

/** One running interface (GlueXML or FrameXML) on the page's canvas. */
interface Mounted {
  readonly ui: ReturnType<typeof createInterface>;
  readonly layout: Layout;
  readonly renderer: UiRenderer;
  readonly input: Input;
  dispose(): void;
}

async function boot(locale: ClientLocale): Promise<void> {
  if (!gateway) throw new Error("VITE_GATEWAY_ORIGIN is not set (see .env.example)");
  const fileUrl = (path: string) => `${gateway}/v1/${locale}/file?path=${encodeURIComponent(path)}`;
  const read = async (path: string): Promise<Response | undefined> => {
    const response = await fetch(fileUrl(path));
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`gateway answered ${response.status} for ${path}`);
    return response;
  };
  const readBytes = async (path: string) => {
    const response = await read(path);
    return response ? new Uint8Array(await response.arrayBuffer()) : undefined;
  };

  show("Loading…");
  // Race, class and zone names of the character list, in this locale.
  const tables = CharacterTables.load(locale, readBytes);
  const defaults = fetch(`${gateway}/v1/${locale}/cvar-defaults`).then(async (response) => {
    if (!response.ok) throw new Error(`gateway answered ${response.status} for the CVar defaults`);
    return new Map(Object.entries(await response.json() as Record<string, string>));
  });
  const engineTables = fetch(`${gateway}/v1/engine-tables`).then(async (response) => {
    if (!response.ok) throw new Error(`gateway answered ${response.status} for the engine tables`);
    return await response.json() as EngineTables;
  });
  const configResponse = await fetch(`${gateway}/v1/config`);
  const config = configResponse.ok ? new Map(Object.entries(await configResponse.json() as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])) : new Map<string, string>();

  const canvas = document.getElementById("screen") as HTMLCanvasElement;
  const resize = () => {
    canvas.width = Math.round(window.innerWidth * devicePixelRatio);
    canvas.height = Math.round(window.innerHeight * devicePixelRatio);
  };
  resize();
  window.addEventListener("resize", resize);

  const cvars = new CVars(config, locale, await defaults);
  const inputState: InputState = idleInput();
  const fonts = new Fonts(fileUrl);
  const text = new TextRenderer(fonts);
  const screen = () => ({ width: canvas.width, height: canvas.height });
  let current: Mounted | undefined;

  /** Loads an interface's TOC, its fonts and runs it; `install` gives it its engine functions first. */
  const readText = async (path: string) => (await read(path))?.text();
  /** `prepare` runs after the TOC's files are fetched and before they run (the world fetches its add-ons there). */
  const mount = async (toc: string, install: (runtime: UiRuntime) => void,
    prepare?: (ui: ReturnType<typeof createInterface>) => Promise<void>): Promise<Mounted> => {
    const ui = createInterface();
    install(ui.runtime);
    ui.runtime.onError = (error) => console.error(`[lua] ${error.message}`);
    const order = await ui.loader.fetchToc(toc, readText);
    await prepare?.(ui);
    const failedFonts = await fonts.load(ui.loader.fontFiles());
    if (failedFonts.length > 0) console.warn(`[fonts] could not load ${failedFonts.join(", ")}`);
    const lookup = (name: string): Region | undefined => {
      ui.runtime.lua.getGlobal(name);
      const object = ui.runtime.objectAt(-1);
      ui.runtime.lua.pop(1);
      return object instanceof Frame || object instanceof Texture || object instanceof FontString ? object : undefined;
    };
    const layout = new Layout({ left: 0, bottom: 0, width: 768 * canvas.width / canvas.height, height: 768 }, text, lookup);
    // GetLeft, GetWidth & co. answer in the region's own scale.
    ui.layout = {
      rect: (region) => {
        // Scripts change the interface and ask for sizes in the same frame (SetText, then GetHeight):
        // they must see the current layout, not the one cached for the last drawn frame.
        layout.invalidate();
        const rect = layout.rect(region);
        if (!rect) return undefined;
        const scale = layout.scaleOf(region);
        return { left: rect.left / scale, bottom: rect.bottom / scale, width: rect.width / scale, height: rect.height / scale };
      },
      stringWidth: (fontString, wrapWidth) => text.width(fontString, wrapWidth),
      stringHeight: (fontString) => text.height(fontString, fontString.width || undefined),
    };
    const started = performance.now();
    ui.loader.run(order);
    console.info(`[ui] ${toc}: ${order.length} files, ${ui.runtime.frames.length} frames in ${Math.round(performance.now() - started)} ms`);
    const renderer = new UiRenderer(canvas, ui.runtime, layout, text, async (path) => {
      const bytes = await readBytes(path);
      return bytes ? decodeBlp(bytes, path) : undefined;
    });
    const input = new Input(canvas, ui.runtime, renderer, inputState);
    return {
      ui, layout, renderer, input,
      dispose: () => { input.dispose(); renderer.dispose(); ui.runtime.close(); },
    };
  };

  // ------------------------------------------------------------------ the world
  let worldClient: WorldClient | undefined;
  const enterWorld = async (client: WorldClient) => {
    worldClient = client;
    show("Loading…");
    const glue = current;
    current = undefined;
    glueRuntime = undefined;
    glue?.dispose();
    const [characters, worldTables, engine] = await Promise.all([tables, WorldTables.load(locale, readBytes), engineTables]);
    client.languageName = (id) => worldTables.languageName(id);
    client.channels.configure(worldTables.chatChannels(), worldTables.emotes());
    // Spells are named from the locale's Spell.dbc through the gateway; the book's tabs from the client.
    const spellsReady = client.spells.configure(
      async (ids) => {
        const response = await fetch(`${gateway}/v1/${locale}/spells?ids=${ids.join(",")}`);
        if (!response.ok) throw new Error(`gateway answered ${response.status} for spell records`);
        return await response.json() as SpellRecord[];
      },
      // The General tab as Wow.exe's SpellBookFrame.cpp makes it.
      { nameKey: "GENERAL_SPELLS", icon: "Interface\\Icons\\Ability_Kick" },
      worldTables.talentTabs(client.world.player.classId));
    // Equipped and action bar items: class and icon from the locale's Item.dbc through the gateway.
    const itemsReady = client.items.configure(async (ids) => {
      const response = await fetch(`${gateway}/v1/${locale}/items?ids=${ids.join(",")}`);
      if (!response.ok) throw new Error(`gateway answered ${response.status} for item records`);
      return await response.json() as ItemRecord[];
    }).then(() => client.items.want(client.spells.itemActions()));
    let addOns: AddOns | undefined;
    let bindings: Bindings | undefined;
    const world = await mount("Interface\\FrameXML\\FrameXML.toc", (runtime) => installWorldApi(runtime, {
      locale, cvars, input: inputState, screen, videoCaps: () => videoCaps(canvas),
      world: client.world, characters, tables: worldTables, latency: () => client.session.latency,
      engine, chat: client.chat, spells: client.spells, channels: client.channels, items: client.items, itemCache: client.itemCache, inventory: client.inventory, cursor: client.cursor, casting: client.casting,
      send: (opcode, payload) => client.session.send(opcode, payload),
    }), async (ui) => {
      const entries = await fetch(`${gateway}/v1/${locale}/addons`).then(async (response) => {
        if (!response.ok) throw new Error(`gateway answered ${response.status} for the add-on list`);
        return await response.json() as AddOnEntry[];
      });
      addOns = await AddOns.fetch(ui.runtime, ui.loader, entries, readText);
      addOns.install();
      // The binding commands and a new account's keys, both from the client.
      const [bindingsXml, defaultKeys] = await Promise.all([readText("Interface\\FrameXML\\Bindings.xml"), readText("WTF\\DefaultBindings.wtf")]);
      if (bindingsXml === undefined || defaultKeys === undefined) throw new Error("The client has no Bindings.xml or DefaultBindings.wtf");
      bindings = new Bindings(ui.runtime, bindingsXml, defaultKeys);
      bindings.install();
    });
    world.input.bindings = (key, down) => bindings?.press(key, down) ?? false;
    addOns?.loadAtStart();
    // What the engine fires once the interface is loaded and the character is in the world: saved
    // settings, the chat colors and windows (applied by FloatingChatFrame_Update), login, the world.
    // Then what the server said meanwhile (the message of the day), and from now on as it comes.
    worldStart(world.ui.runtime);
    client.text = (name) => world.ui.runtime.globalString(name);
    await Promise.all([spellsReady, itemsReady]);
    client.attach((event, ...args) => world.ui.runtime.fireEvent(event, ...args));
    // The starting chat channels, as the client joins them after loading.
    const zone = client.world.player.zone;
    client.channels.joinStarting(characters.zoneName(zone) ?? "", characters.isCity(zone));
    current = world;
    status.hidden = true;
    Object.assign(window, { wotlk: { ui: world.ui, renderer: world.renderer, layout: world.layout, cvars, client } });
  };

  // ------------------------------------------------------------------ the glue screens
  let glueRuntime: UiRuntime | undefined;
  const session = new GlueSession({
    locale, cvars, tables: await tables,
    connect: (route) => WebSocketByteStream.connect(`${gateway.replace(/^http/, "ws")}${route}`),
    text: (name) => glueRuntime?.globalString(name),
    fire: (event, ...args) => glueRuntime?.fireEvent(event, ...args),
    log: (message, error) => console.warn(`[session] ${message}`, error),
    enterWorld: (client) => {
      enterWorld(client).catch((error: unknown) => {
        console.error(error);
        show(`Could not start: ${error instanceof Error ? error.message : String(error)}`);
      });
    },
  });
  const glue = await mount("Interface\\GlueXML\\GlueXML.toc", (runtime) => {
    glueRuntime = runtime;
    installGlueApi(runtime, { locale, cvars, input: inputState, session, screen, videoCaps: () => videoCaps(canvas) });
  });
  glue.ui.runtime.fireEvent("FRAMES_LOADED");
  // The engine starts the glue screens with this event; GlueParent then shows the login screen.
  glue.ui.runtime.fireEvent("SET_GLUE_SCREEN", "login");
  current = glue;
  status.hidden = true;
  document.documentElement.lang = locale === "deDE" ? "de" : "en";
  // For checks from the browser console.
  Object.assign(window, { wotlk: { ui: glue.ui, renderer: glue.renderer, layout: glue.layout, cvars, session } });
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("autologin")) void autoLogin(glue.ui.runtime);

  let last = performance.now();
  const frame = (now: number) => {
    const elapsed = Math.min(0.25, (now - last) / 1000);
    last = now;
    const shown = current;
    if (shown) {
      // An item on the cursor is drawn as the cursor; the system pointer hides meanwhile.
      const held = worldClient?.cursor.held;
      const heldIcon = held ? worldClient?.items.records.get(held.item.entry)?.icon || "Interface\\Icons\\INV_Misc_QuestionMark" : undefined;
      shown.renderer.cursor = heldIcon ? { icon: heldIcon, x: inputState.cursorX, y: inputState.cursorY } : undefined;
      canvas.style.cursor = heldIcon ? "none" : "";
      shown.input.now = now;
      shown.ui.runtime.update(elapsed);
      shown.input.sync();
      shown.renderer.render(canvas.width, canvas.height, shown.input);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/**
 * Development only (`?autologin`, with the gateway started with --test-login): logs the local test
 * account in through the client's own login screen, as if typed, so checks need no one at the keyboard.
 * AccountLogin_Login clears the password box itself.
 */
async function autoLogin(runtime: UiRuntime): Promise<void> {
  const response = await fetch(`${gateway}/v1/dev/test-login`);
  if (!response.ok) {
    console.warn(`[autologin] the gateway has no test login (${response.status}); start it with --test-login`);
    return;
  }
  const { account, password } = await response.json() as { account: string; password: string };
  const { lua } = runtime;
  lua.pushString(account);
  lua.setGlobal("AUTOLOGIN_ACCOUNT");
  lua.pushString(password);
  lua.setGlobal("AUTOLOGIN_PASSWORD");
  try {
    lua.run(`AccountLoginAccountEdit:SetText(AUTOLOGIN_ACCOUNT); AccountLoginPasswordEdit:SetText(AUTOLOGIN_PASSWORD)
      AUTOLOGIN_ACCOUNT, AUTOLOGIN_PASSWORD = nil, nil
      AccountLogin_Login()`, "=autologin");
  } catch (error) {
    runtime.report(String(error));
  }
}

const locale = chosenLocale();
if (locale) {
  boot(locale).catch((error: unknown) => {
    console.error(error);
    show(`Could not start: ${error instanceof Error ? error.message : String(error)}`);
  });
} else chooseLocale();
