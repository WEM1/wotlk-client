// The page: picks the locale, loads the client's GlueXML of that locale through the gateway and runs
// it like the engine does, drawing every frame.

import { CVars } from "../glue/CVars.ts";
import { installGlueApi } from "../glue/GlueApi.ts";
import { isClientLocale, type ClientLocale } from "../locale/ClientLocale.ts";
import { decodeBlp } from "../render/Blp.ts";
import { Input } from "../render/Input.ts";
import { Fonts, TextRenderer } from "../render/Text.ts";
import { UiRenderer } from "../render/UiRenderer.ts";
import { createInterface } from "../ui/Interface.ts";
import { Layout } from "../ui/Layout.ts";
import { FontString, Frame, Texture, type Region } from "../ui/objects.ts";

const LOCALE_KEY = "wotlk-web.locale";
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

async function boot(locale: ClientLocale): Promise<void> {
  if (!gateway) throw new Error("VITE_GATEWAY_ORIGIN is not set (see .env.example)");
  const fileUrl = (path: string) => `${gateway}/v1/${locale}/file?path=${encodeURIComponent(path)}`;
  const read = async (path: string): Promise<Response | undefined> => {
    const response = await fetch(fileUrl(path));
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`gateway answered ${response.status} for ${path}`);
    return response;
  };

  show("Loading…");
  const configResponse = await fetch(`${gateway}/v1/config`);
  const config = configResponse.ok ? new Map(Object.entries(await configResponse.json() as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])) : new Map<string, string>();

  const canvas = document.getElementById("screen") as HTMLCanvasElement;
  const resize = () => {
    canvas.width = Math.round(window.innerWidth * devicePixelRatio);
    canvas.height = Math.round(window.innerHeight * devicePixelRatio);
  };
  resize();
  window.addEventListener("resize", resize);

  const ui = createInterface();
  const cvars = new CVars(config, locale);
  installGlueApi(ui.runtime, {
    locale, cvars,
    screen: () => ({ width: canvas.width, height: canvas.height }),
    login: (account) => console.info(`[glue] DefaultServerLogin(${account}): not connected yet`),
    cancelLogin: () => {}, serverName: () => undefined, isConnected: () => false, disconnect: () => {},
  });
  ui.runtime.onError = (error) => console.error(`[lua] ${error.message}`);

  const order = await ui.loader.fetchToc("Interface\\GlueXML\\GlueXML.toc", async (path) => (await read(path))?.text());

  const fonts = new Fonts(fileUrl);
  const failedFonts = await fonts.load(ui.loader.fontFiles());
  if (failedFonts.length > 0) console.warn(`[fonts] could not load ${failedFonts.join(", ")}`);
  const text = new TextRenderer(fonts);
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
      const rect = layout.rect(region);
      if (!rect) return undefined;
      const scale = layout.scaleOf(region);
      return { left: rect.left / scale, bottom: rect.bottom / scale, width: rect.width / scale, height: rect.height / scale };
    },
    stringWidth: (fontString) => text.width(fontString),
    stringHeight: (fontString) => text.height(fontString, fontString.width || undefined),
  };

  ui.loader.run(order);
  const renderer = new UiRenderer(canvas, ui.runtime, layout, text, async (path) => {
    const response = await read(path);
    return response ? decodeBlp(new Uint8Array(await response.arrayBuffer()), path) : undefined;
  });
  const input = new Input(canvas, ui.runtime, renderer);

  ui.runtime.fireEvent("FRAMES_LOADED");
  ui.runtime.lua.run('SetGlueScreen("login")', "=engine");
  status.hidden = true;
  document.documentElement.lang = locale === "deDE" ? "de" : "en";

  let last = performance.now();
  const frame = (now: number) => {
    const elapsed = Math.min(0.25, (now - last) / 1000);
    last = now;
    input.now = now;
    ui.runtime.update(elapsed);
    input.sync();
    renderer.render(canvas.width, canvas.height, input);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  // For checks from the browser console.
  Object.assign(window, { wotlk: { ui, renderer, layout, cvars } });
}

const locale = chosenLocale();
if (locale) {
  boot(locale).catch((error: unknown) => {
    console.error(error);
    show(`Could not start: ${error instanceof Error ? error.message : String(error)}`);
  });
} else chooseLocale();
