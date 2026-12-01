// Loads an interface (GlueXML or FrameXML) from its TOC: every file is fetched first, then run in
// order — Lua files as chunks, XML files as frames, regions, fonts and templates.

import { FRAME_POINTS, FontObject, FontString, Frame, Texture, WIDGET_TYPES, isA, type Anchor, type Animation,
  type AnimationGroup, type AnimationType, type Color, type DrawLayer, type FramePoint, type Region, type ScriptObject,
  type UiObject, type WidgetType } from "./objects.ts";
import { isAnimationType, newAnimation, newAnimationGroup } from "./animations.ts";
import { applyMessageAttributes } from "./messageFrames.ts";
import { modelState, setModelFile } from "./modelFrames.ts";
import { makeColorSelectTexture } from "./colorSelect.ts";
import type { CreateHooks } from "./methods.ts";
import type { UiRuntime } from "./UiRuntime.ts";
import { LuaError } from "../lua/Lua.ts";
import { parseSchemaNames, parseXml, withSchemaNames, type XmlElement, type XmlSchemaNames } from "./Xml.ts";

/** The client's UI schema; GlueXML refers to the same file (..\FrameXML\UI.xsd). */
const SCHEMA_PATH = "Interface\\FrameXML\\UI.xsd";

/** Reads one client file (backslash path); `undefined` when the client has no such file. */
export type ReadFile = (path: string) => Promise<string | undefined>;

const WIDGETS = new Set<string>(WIDGET_TYPES);
const TEXTURE_ELEMENTS: Readonly<Record<string, [key: string, layer: DrawLayer]>> = {
  NormalTexture: ["normalTexture", "ARTWORK"], PushedTexture: ["pushedTexture", "ARTWORK"],
  HighlightTexture: ["highlightTexture", "HIGHLIGHT"], DisabledTexture: ["disabledTexture", "ARTWORK"],
  CheckedTexture: ["checkedTexture", "OVERLAY"], DisabledCheckedTexture: ["disabledCheckedTexture", "OVERLAY"],
  ThumbTexture: ["thumbTexture", "OVERLAY"], BarTexture: ["barTexture", "ARTWORK"],
  ColorWheelTexture: ["colorWheelTexture", "ARTWORK"], ColorWheelThumbTexture: ["colorWheelThumbTexture", "OVERLAY"],
  ColorValueTexture: ["colorValueTexture", "ARTWORK"], ColorValueThumbTexture: ["colorValueThumbTexture", "OVERLAY"],
};
const FONT_ELEMENTS: Readonly<Record<string, string>> = {
  NormalFont: "normalFont", HighlightFont: "highlightFont", DisabledFont: "disabledFont",
};

/** `a\b\..\c.lua` → `a\c.lua`; the client's paths are case-insensitive backslash paths. */
export function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replaceAll("/", "\\").split("\\")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return parts.join("\\");
}

const directoryOf = (path: string) => path.slice(0, path.lastIndexOf("\\") + 1);
const bool = (value: string | undefined) => value?.toLowerCase() === "true";
const number = (value: string | undefined, fallback = 0) => {
  const parsed = Number(value);
  return value !== undefined && Number.isFinite(parsed) ? parsed : fallback;
};
const child = (element: XmlElement, name: string) => element.children.find((c) => c.name === name);

function dimension(element: XmlElement | undefined): { x: number; y: number } | undefined {
  if (!element) return undefined;
  const abs = child(element, "AbsDimension");
  if (abs) return { x: number(abs.attributes.get("x")), y: number(abs.attributes.get("y")) };
  if (element.attributes.has("x") || element.attributes.has("y")) {
    return { x: number(element.attributes.get("x")), y: number(element.attributes.get("y")) };
  }
  return undefined;
}

function inset(element: XmlElement | undefined): { left: number; right: number; top: number; bottom: number } | undefined {
  if (!element) return undefined;
  const source = child(element, "AbsInset") ?? element;
  const side = (name: string) => number(source.attributes.get(name));
  return { left: side("left"), right: side("right"), top: side("top"), bottom: side("bottom") };
}

function absValue(element: XmlElement | undefined): number | undefined {
  if (!element) return undefined;
  const value = child(element, "AbsValue")?.attributes.get("val") ?? element.attributes.get("val");
  return value === undefined ? undefined : number(value);
}

function color(element: XmlElement | undefined): Color | undefined {
  if (!element) return undefined;
  const channel = (name: string, fallback: number) => number(element.attributes.get(name), fallback);
  return { r: channel("r", 0), g: channel("g", 0), b: channel("b", 0), a: channel("a", 1) };
}

export class UiLoader implements CreateHooks {
  readonly #runtime: UiRuntime;
  readonly #files = new Map<string, string>();
  readonly #fonts = new Map<string, FontObject>();
  readonly #unknown = new Set<string>();
  #schema: XmlSchemaNames | undefined;

  constructor(runtime: UiRuntime) {
    this.#runtime = runtime;
  }

  // ------------------------------------------------------------------ fetching

  /**
   * Fetches the TOC and everything it reaches (XML `Script`/`Include` files) plus the client's UI
   * schema, whose spelling of element and attribute names the XML is read with; answers the run order.
   */
  async fetchToc(tocPath: string, read: ReadFile): Promise<string[]> {
    const [toc, schema] = await Promise.all([read(tocPath), read(SCHEMA_PATH)]);
    if (toc === undefined) throw new Error(`The client has no ${tocPath}`);
    if (schema === undefined) throw new Error(`The client has no ${SCHEMA_PATH}`);
    this.#schema = parseSchemaNames(schema);
    const directory = directoryOf(tocPath);
    const order = toc.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"))
      .map((entry) => normalizePath(directory + entry));
    const pending = [...order];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const batch = pending.splice(0).filter((path) => !seen.has(path.toLowerCase()));
      for (const path of batch) seen.add(path.toLowerCase());
      const texts = await Promise.all(batch.map((path) => read(path)));
      batch.forEach((path, index) => {
        const text = texts[index];
        if (text === undefined) return;
        this.#files.set(path.toLowerCase(), text);
        if (path.toLowerCase().endsWith(".xml")) {
          for (const match of text.matchAll(/<(?:Script|Include)\s[^>]*\bfile\s*=\s*"([^"]+)"/gi)) {
            pending.push(normalizePath(directoryOf(path) + match[1]!));
          }
        }
      });
    }
    return order;
  }

  // ------------------------------------------------------------------ running

  /** The fetched files' texts by lower-cased path (the API gap scan reads them). */
  sources(): ReadonlyMap<string, string> {
    return this.#files;
  }

  /** The font files the fetched XML names (`font="Fonts\…"`), to load before any script measures text. */
  fontFiles(): Set<string> {
    const files = new Set<string>();
    for (const [path, text] of this.#files) {
      if (!path.endsWith(".xml")) continue;
      for (const match of text.matchAll(/\bfont\s*=\s*"([^"]+\.ttf)"/gi)) files.add(match[1]!);
    }
    return files;
  }

  /** While an add-on loads: its name and the registry reference of its private table. */
  #wrapper: { readonly name: string; readonly table: number } | undefined;

  /**
   * Runs the files of `fetchToc` in order. Errors are reported to the runtime; loading goes on.
   * With `addOn`, each Lua file (also through XML `<Script file>`) is called with two arguments, the
   * add-on's name and one table shared by all its files (`local name, ns = ...`): Wow.exe 0x5F80B0
   * LoadAddOn creates the table and passes the name as FrameXML_CreateFrames' wrapper (0x814340), and
   * FrameScript_ExecuteBuffer (0x818E50) calls the chunk with both. FrameXML's own files get none.
   */
  run(order: readonly string[], addOn?: string): void {
    if (addOn === undefined) {
      for (const path of order) this.#runFile(path);
      return;
    }
    const lua = this.#runtime.lua;
    lua.newTable();
    const outer = this.#wrapper;
    this.#wrapper = { name: addOn, table: lua.ref() };
    try {
      for (const path of order) this.#runFile(path);
    } finally {
      lua.unref(this.#wrapper.table);
      this.#wrapper = outer;
    }
  }

  #runFile(path: string): void {
    const text = this.#files.get(path.toLowerCase());
    if (text === undefined) {
      this.#runtime.report(`${path}: file not found`);
      return;
    }
    if (path.toLowerCase().endsWith(".lua")) {
      try {
        const lua = this.#runtime.lua;
        const wrapper = this.#wrapper;
        if (!wrapper) lua.run(text, `@${path}`, true);
        else {
          lua.load(text, `@${path}`);
          lua.pushString(wrapper.name);
          lua.pushRef(wrapper.table);
          lua.pcall(2, 0, true);
        }
      } catch (error) {
        this.#runtime.scriptError(error instanceof LuaError ? error : String(error));
      }
    } else if (path.toLowerCase().endsWith(".xml")) {
      let root: XmlElement;
      try {
        root = parseXml(text, path);
        if (this.#schema) root = withSchemaNames(root, this.#schema);
      } catch (error) {
        this.#runtime.report(error instanceof Error ? error.message : String(error));
        return;
      }
      this.#ui(root, path);
    }
  }

  #ui(root: XmlElement, file: string): void {
    for (const element of root.children) {
      switch (element.name) {
        case "Script": {
          const source = element.attributes.get("file");
          if (source) this.#runFile(normalizePath(directoryOf(file) + source));
          if (element.text.trim()) {
            try {
              this.#runtime.lua.run(`${"\n".repeat(element.line - 1)}${element.text}`, `@${file}`, true);
            } catch (error) {
              this.#runtime.scriptError(error instanceof LuaError ? error : String(error));
            }
          }
          break;
        }
        case "Include": {
          const source = element.attributes.get("file");
          if (source) this.#runFile(normalizePath(directoryOf(file) + source));
          break;
        }
        case "Font":
          this.#font(element, file);
          break;
        case "Texture":
        case "FontString":
          if (bool(element.attributes.get("virtual"))) this.#template(element, file);
          else this.#warn(file, element, `a top-level ${element.name} without a parent is not supported`);
          break;
        default:
          if (WIDGETS.has(element.name)) this.#frame(element, undefined, file);
          else this.#warnOnce(element.name, file, element);
      }
    }
  }

  #template(element: XmlElement, file: string): void {
    const name = element.attributes.get("name");
    if (!name) return this.#warn(file, element, "a virtual element without a name");
    this.#runtime.templates.set(name.toLowerCase(), { element, file });
  }

  #warn(file: string, element: XmlElement, message: string): void {
    this.#runtime.report(`${file}:${element.line}: ${message}`);
  }

  #warnOnce(name: string, file: string, element: XmlElement): void {
    if (this.#unknown.has(name)) return;
    this.#unknown.add(name);
    this.#warn(file, element, `element <${name}> is not supported yet`);
  }

  /** Templates named in `inherits`, outermost first: each one's own `inherits` before it. */
  #inheritance(inherits: string | undefined, file: string, element: XmlElement, seen = new Set<string>(), quiet = false): { element: XmlElement; file: string }[] {
    const chain: { element: XmlElement; file: string }[] = [];
    for (const raw of (inherits ?? "").split(",")) {
      const name = raw.trim();
      if (!name) continue;
      const template = this.#runtime.templates.get(name.toLowerCase());
      if (!template) {
        if (!quiet && !this.#fonts.has(name.toLowerCase())) this.#warn(file, element, `unknown template "${name}"`);
        continue;
      }
      if (seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      chain.push(...this.#inheritance(template.element.attributes.get("inherits"), template.file, template.element, seen, quiet), template);
    }
    return chain;
  }

  #name(raw: string | undefined, parent: Frame | undefined): string | undefined {
    if (!raw) return undefined;
    // $parent is the nearest named ancestor: unnamed frames in between do not count.
    let named: Frame | undefined = parent;
    while (named && !named.name) named = named.parent;
    return raw.replace(/\$parent/gi, named?.name ?? "");
  }

  #text(value: string): string {
    return this.#runtime.globalString(value) ?? value;
  }

  // ------------------------------------------------------------------ frames

  /** A frame from XML (or registers it as a template); runs its OnLoad after its children. */
  #frame(element: XmlElement, parent: Frame | undefined, file: string): Frame | undefined {
    if (bool(element.attributes.get("virtual"))) {
      this.#template(element, file);
      return undefined;
    }
    // The parent attribute is inherited like the others: FloatingChatFrameTemplate names UIParent,
    // OptionsFrameTemplate GlueParent, and frames made from them have that parent (their OnLoad reads
    // its level: FCFClickAnywhereButton_OnLoad sets the parent's level − 1, which the client refuses
    // below 0, Wow.exe 0x49e9d0). The element's own attribute, else the last template's.
    const parentName = element.attributes.get("parent")
      ?? this.#inheritance(element.attributes.get("inherits"), file, element, new Set(), true).findLast((source) => source.element.attributes.has("parent"))?.element.attributes.get("parent");
    let actualParent = parent;
    if (parentName) {
      const named = this.#lookup(this.#name(parentName, parent) ?? parentName);
      if (named instanceof Frame) actualParent = named;
      else this.#warn(file, element, `parent "${parentName}" does not exist`);
    }
    const frame = this.#runtime.newFrame(element.name as WidgetType, this.#name(element.attributes.get("name"), actualParent), actualParent);
    this.#parentKey(frame, actualParent, element, file);
    this.#applyFrame(frame, element, file);
    this.#runtime.callScript(frame, "OnLoad");
    return frame;
  }

  /**
   * Templates first, then the element itself: later attributes and children add to or replace earlier
   * ones. All attributes (id, hidden, …) are set before any child is made, so a child's OnLoad sees
   * its parent's (PartyFrameTemplates.xml's pet frames read their parent's id).
   */
  #applyFrame(frame: Frame, element: XmlElement, file: string): void {
    const sources = [...this.#inheritance(element.attributes.get("inherits"), file, element), { element, file }];
    for (const source of sources) this.#frameAttributes(frame, source.element);
    for (const source of sources) this.#frameChildren(frame, source.element, source.file);
    // A button's text goes into its <ButtonText>, which the children made.
    const text = sources.findLast((source) => source.element.attributes.has("text"))?.element.attributes.get("text");
    if (text !== undefined) this.#buttonText(frame).text = this.#text(text);
  }

  #frameAttributes(frame: Frame, element: XmlElement): void {
    const a = element.attributes;
    if (a.has("hidden")) frame.shown = !bool(a.get("hidden"));
    if (bool(a.get("setAllPoints"))) this.#setAllPoints(frame);
    if (a.has("toplevel")) frame.toplevel = bool(a.get("toplevel"));
    if (a.has("movable")) frame.movable = bool(a.get("movable"));
    if (a.has("resizable")) frame.state.set("resizable", bool(a.get("resizable")));
    if (a.has("enableMouse")) frame.mouseEnabled = bool(a.get("enableMouse"));
    if (a.has("enableKeyboard")) frame.keyboardEnabled = bool(a.get("enableKeyboard"));
    if (a.has("clampedToScreen")) frame.clampedToScreen = bool(a.get("clampedToScreen"));
    if (a.has("frameStrata")) frame.strata = a.get("frameStrata")!.toUpperCase() as Frame["strata"];
    // frameLevel above 0 goes through SetFrameLevel; 0 keeps the template's level (benilla loader/geometry.rs, 0x7699c5).
    if (a.has("frameLevel") && number(a.get("frameLevel")) > 0) this.#runtime.setFrameLevel(frame, number(a.get("frameLevel")));
    if (a.has("id")) frame.id = number(a.get("id"));
    if (a.has("alpha")) frame.alpha = number(a.get("alpha"), 1);
    if (a.has("scale")) frame.scale = number(a.get("scale"), 1);
    if (a.has("letters")) frame.state.set("maxLetters", number(a.get("letters")));
    // A Model's file, fog distances and glow (ModelFFX); a fog colour turns its fog on, as SetFogColor.
    if (isA(frame.type, "Model")) {
      if (a.has("file")) setModelFile(frame, a.get("file"));
      if (a.has("fogNear")) modelState(frame).fog.near = number(a.get("fogNear"));
      if (a.has("fogFar")) modelState(frame).fog.far = number(a.get("fogFar"), 1);
      if (a.has("glow")) modelState(frame).glow = number(a.get("glow"));
    }
    // bytes="n" keeps n - 1 bytes, as SetMaxBytes (Wow.exe 0x96755e).
    if (a.has("bytes")) frame.state.set("maxBytes", Math.max(0, Math.trunc(number(a.get("bytes")))));
    for (const key of ["password", "numeric", "autoFocus", "multiLine"]) {
      if (a.has(key)) frame.state.set(key, bool(a.get(key)));
    }
    if (a.has("historyLines")) frame.state.set("historyLines", number(a.get("historyLines")));
    // ignoreArrows is the alt-arrow-key mode's flag (Wow.exe 0x96746a sets bit 0x10 at +0x2a0, as SetAltArrowKeyMode 0x976890 -> 0x962c30).
    if (a.has("ignoreArrows")) frame.state.set("altArrowKeyMode", bool(a.get("ignoreArrows")));
    if (a.has("orientation")) frame.state.set("orientation", a.get("orientation")!.toUpperCase());
    if (a.has("minValue")) frame.state.set("min", number(a.get("minValue")));
    if (a.has("maxValue")) frame.state.set("max", number(a.get("maxValue")));
    if (a.has("defaultValue")) frame.state.set("value", number(a.get("defaultValue")));
    if (a.has("valueStep")) frame.state.set("step", number(a.get("valueStep")));
    if (a.has("hyperlinkFormat")) frame.state.set("hyperlinkFormat", a.get("hyperlinkFormat"));
    if (a.has("checked")) frame.state.set("checked", bool(a.get("checked")));
    applyMessageAttributes(frame, a, number);
  }

  #frameChildren(frame: Frame, element: XmlElement, file: string): void {
    for (const item of element.children) {
      switch (item.name) {
        case "Size": {
          const size = dimension(item);
          if (size) { frame.width = size.x; frame.height = size.y; }
          break;
        }
        case "Anchors": this.#anchors(frame, item, frame.parent); break;
        case "Layers":
          for (const layer of item.children) {
            const level = (layer.attributes.get("level") ?? "ARTWORK").toUpperCase() as DrawLayer;
            for (const element of layer.children) {
              const region = element.name === "Texture" ? this.#texture(element, frame, level, file)
                : element.name === "FontString" ? this.#fontString(element, frame, level, file) : undefined;
              // A texture with neither a size nor anchors (here or in its templates) fills its frame:
              // PlayerFrame.xml's PlayerFrameTexture is cropped to exactly the frame's 232x100. A font
              // string stays unplaced until its code anchors it, and then is as wide as its text
              // (QuestInfo.xml's QuestInfoItemReceiveText, with the reward money just right of it).
              if (region instanceof Texture && region.anchors.length === 0 && region.width === 0 && region.height === 0) this.#setAllPoints(region);
            }
          }
          break;
        case "Frames":
          for (const nested of item.children) {
            if (WIDGETS.has(nested.name)) this.#frame(nested, frame, file);
            else this.#warnOnce(nested.name, file, nested);
          }
          break;
        case "Scripts": this.#scripts(frame, item, file); break;
        case "Backdrop": this.#backdrop(frame, item); break;
        case "HitRectInsets": {
          const insets = inset(item);
          if (insets) frame.hitRectInsets = insets;
          break;
        }
        case "TextInsets": {
          const insets = inset(item);
          if (insets) frame.state.set("textInsets", [insets.left, insets.right, insets.top, insets.bottom]);
          break;
        }
        case "PushedTextOffset": {
          const offset = dimension(child(item, "Offset") ?? item);
          if (offset) frame.state.set("pushedTextOffset", offset);
          break;
        }
        case "ButtonText": {
          // A button's text is drawn above its state textures.
          const text = this.#fontString(item, frame, "OVERLAY", file);
          if (text) {
            const previous = frame.state.get("fontString") as FontString | undefined;
            if (previous && previous !== text) frame.regions.splice(frame.regions.indexOf(previous), 1);
            text.font.parentFont ??= frame.state.get("normalFont") as FontObject | undefined;
            // Without anchors of its own, a button's text sits in the button's center.
            if (text.anchors.length === 0) text.anchors = [{ point: "CENTER", relativeTo: frame, relativePoint: "CENTER", x: 0, y: 0 }];
            frame.state.set("fontString", text);
          }
          break;
        }
        case "FontString":
        case "FontStringHeader1":
        case "FontStringHeader2":
        case "FontStringHeader3": {
          // An EditBox's or SimpleHTML's own font; a SimpleHTML has one per block type.
          const key = item.name === "FontString" ? "font" : `htmlFont.H${item.name.slice(-1)}`;
          const font = (frame.state.get(key) as FontObject | undefined) ?? new FontObject(undefined);
          frame.state.set(key, font);
          this.#fontProperties(font, item, file);
          break;
        }
        case "ScrollChild":
          for (const nested of item.children) {
            const scrollChild = WIDGETS.has(nested.name) ? this.#frame(nested, frame, file) : undefined;
            if (scrollChild) frame.state.set("scrollChild", scrollChild);
          }
          break;
        case "FogColor": {
          const c = color(item);
          if (c) Object.assign(modelState(frame).fog, { on: true, color: [c.r, c.g, c.b] });
          break;
        }
        case "Animations":
          for (const groupElement of item.children) {
            if (groupElement.name === "AnimationGroup") this.#animationGroup(groupElement, frame, file);
            else this.#warnOnce(groupElement.name, file, groupElement);
          }
          break;
        case "Attributes":
          for (const attribute of item.children) {
            if (attribute.name !== "Attribute") continue;
            const a = attribute.attributes;
            const name = a.get("name");
            if (!name) continue;
            const type = (a.get("type") ?? "string").toLowerCase();
            const raw = a.get("value");
            const value = type === "nil" ? undefined : type === "boolean" ? bool(raw) : type === "number" ? number(raw) : raw ?? "";
            this.#runtime.setAttribute(frame, name, value);
          }
          break;
        case "BarColor": {
          const tint = color(item);
          if (tint) frame.state.set("barColor", tint);
          break;
        }
        // The area a movable frame is dragged by, and the size limits of a resizable one.
        case "TitleRegion": frame.state.set("titleRegion", { anchors: item, size: dimension(child(item, "Size")) }); break;
        case "ResizeBounds": {
          const min = dimension(child(child(item, "minResize") ?? item, "AbsDimension") ?? child(item, "minResize"));
          const max = dimension(child(child(item, "maxResize") ?? item, "AbsDimension") ?? child(item, "maxResize"));
          if (min) frame.state.set("minResize", min);
          if (max) frame.state.set("maxResize", max);
          break;
        }
        default:
          if (item.name in TEXTURE_ELEMENTS) {
            const [key, layer] = TEXTURE_ELEMENTS[item.name]!;
            const texture = this.#texture(item, frame, layer, file);
            if (texture) frame.state.set(key, texture);
            if (texture && key === "colorWheelTexture") makeColorSelectTexture(texture, "colorWheel");
            if (texture && key === "colorValueTexture") makeColorSelectTexture(texture, "colorValue");
          } else if (item.name in FONT_ELEMENTS) {
            const font = this.#lookupFont(item.attributes.get("style"));
            if (font) {
              frame.state.set(FONT_ELEMENTS[item.name]!, font);
              if (item.name === "NormalFont") {
                const text = frame.state.get("fontString") as FontString | undefined;
                if (text) text.font.parentFont = font;
              }
            }
          } else this.#warnOnce(item.name, file, item);
      }
    }
  }

  #buttonText(frame: Frame): FontString {
    let text = frame.state.get("fontString") as FontString | undefined;
    if (!text) {
      text = this.#runtime.newFontString(this.#name("$parentText", frame), frame);
      text.layer = "OVERLAY"; // above the button's state textures
      text.anchors = [{ point: "CENTER", relativeTo: frame, relativePoint: "CENTER", x: 0, y: 0 }];
      text.font.parentFont = frame.state.get("normalFont") as FontObject | undefined;
      frame.state.set("fontString", text);
    }
    return text;
  }

  /** `parentKey="name"`: the parent's Lua table gets the object under that key (3.3). */
  #parentKey(object: UiObject, parent: UiObject | undefined, element: XmlElement, file: string): void {
    let key = element.attributes.get("parentKey");
    if (key === undefined) {
      for (const template of this.#inheritance(element.attributes.get("inherits"), file, element)) {
        key = template.element.attributes.get("parentKey") ?? key;
      }
    }
    if (key === undefined || !parent) return;
    const vm = this.#runtime.lua;
    this.#runtime.pushObject(parent);
    this.#runtime.pushObject(object);
    vm.setField(-2, key);
    vm.pop(1);
  }

  /** An <AnimationGroup> of `region` and its animations; OnLoad runs for each, as for frames. */
  #animationGroup(element: XmlElement, region: Region, file: string): void {
    if (bool(element.attributes.get("virtual"))) return this.#template(element, file);
    const sources = [...this.#inheritance(element.attributes.get("inherits"), file, element), { element, file }];
    const group = newAnimationGroup(this.#runtime, region, this.#name(element.attributes.get("name"), region as Frame));
    this.#parentKey(group, region, element, file);
    const created: ScriptObject[] = [group];
    for (const source of sources) {
      const looping = source.element.attributes.get("looping")?.toUpperCase();
      if (looping === "NONE" || looping === "REPEAT" || looping === "BOUNCE") group.looping = looping;
      for (const item of source.element.children) {
        if (item.name === "Scripts") this.#scripts(group, item, source.file);
        else if (isAnimationType(item.name)) created.push(this.#animation(item, group, source.file));
        else this.#warnOnce(item.name, source.file, item);
      }
    }
    for (const object of created) this.#runtime.callScript(object, "OnLoad");
  }

  #animation(element: XmlElement, group: AnimationGroup, file: string): Animation {
    const animation = newAnimation(this.#runtime, group, element.name as AnimationType,
      // $parent is the nearest named ancestor: the group, or its region when the group has no name.
      element.attributes.get("name")?.replace(/\$parent/gi, group.name ?? group.parent.name ?? ""));
    this.#parentKey(animation, group, element, file);
    const a = element.attributes;
    if (a.has("duration")) animation.duration = number(a.get("duration"));
    if (a.has("order")) animation.order = number(a.get("order"), 1);
    if (a.has("startDelay")) animation.startDelay = number(a.get("startDelay"));
    if (a.has("endDelay")) animation.endDelay = number(a.get("endDelay"));
    if (a.has("smoothing")) animation.smoothing = a.get("smoothing")!.toUpperCase();
    if (a.has("maxFramerate")) animation.maxFramerate = number(a.get("maxFramerate"));
    if (a.has("change")) animation.change = number(a.get("change"));
    if (a.has("scaleX") || a.has("scaleY")) animation.scale = { x: number(a.get("scaleX"), 1), y: number(a.get("scaleY"), 1) };
    if (a.has("offsetX") || a.has("offsetY")) animation.offset = { x: number(a.get("offsetX")), y: number(a.get("offsetY")) };
    if (a.has("degrees")) animation.degrees = number(a.get("degrees"));
    if (a.has("radians")) animation.degrees = number(a.get("radians")) * 180 / Math.PI;
    for (const item of element.children) {
      if (item.name === "Scripts") this.#scripts(animation, item, file);
      else if (item.name === "Origin") {
        const offset = dimension(child(item, "Offset")) ?? { x: 0, y: 0 };
        animation.origin = { point: (item.attributes.get("point") ?? "CENTER").toUpperCase(), x: offset.x, y: offset.y };
      } else this.#warnOnce(item.name, file, item);
    }
    return animation;
  }

  #setAllPoints(region: Region): void {
    region.anchors = [
      { point: "TOPLEFT", relativeTo: region.parent, relativePoint: "TOPLEFT", x: 0, y: 0 },
      { point: "BOTTOMRIGHT", relativeTo: region.parent, relativePoint: "BOTTOMRIGHT", x: 0, y: 0 },
    ];
  }

  #anchors(region: Region, element: XmlElement, parent: Frame | undefined): void {
    for (const item of element.children) {
      if (item.name !== "Anchor") continue;
      const a = item.attributes;
      const at = a.get("point")?.toUpperCase();
      if (!(FRAME_POINTS as readonly string[]).includes(at ?? "")) continue;
      const relativeName = this.#name(a.get("relativeTo"), parent);
      const relative = relativeName ? this.#lookup(relativeName) : undefined;
      const offset = dimension(child(item, "Offset")) ?? { x: number(a.get("x")), y: number(a.get("y")) };
      const anchor: Anchor = {
        point: at as FramePoint,
        relativeTo: relativeName ? (relative as Region | undefined) : parent,
        relativePoint: ((a.get("relativePoint")?.toUpperCase() ?? at) as FramePoint),
        x: offset.x,
        y: offset.y,
      };
      if (relativeName && !relative) anchor.relativeName = relativeName;
      region.anchors = region.anchors.filter((existing) => existing.point !== anchor.point);
      region.anchors.push(anchor);
    }
  }

  #lookup(name: string): Region | undefined {
    const vm = this.#runtime.lua;
    vm.getGlobal(name);
    const object = this.#runtime.objectAt(-1);
    vm.pop(1);
    return object instanceof Frame || object instanceof Texture || object instanceof FontString ? object : undefined;
  }

  #scripts(frame: ScriptObject, element: XmlElement, file: string): void {
    for (const item of element.children) {
      const functionName = item.attributes.get("function");
      if (functionName) {
        const vm = this.#runtime.lua;
        vm.getGlobal(functionName);
        if (vm.isNoneOrNil(-1)) {
          vm.pop(1);
          this.#warn(file, item, `${item.name} function "${functionName}" is not defined`);
          continue;
        }
        this.#runtime.setScript(frame, item.name, vm.ref());
      } else if (item.text.trim()) {
        const ref = this.#runtime.compileHandler(item.name, item.text, file, item.line);
        if (ref >= 0) this.#runtime.setScript(frame, item.name, ref);
      }
    }
  }

  #backdrop(frame: Frame, element: XmlElement): void {
    const a = element.attributes;
    frame.backdrop = {
      bgFile: a.get("bgFile"), edgeFile: a.get("edgeFile"), tile: bool(a.get("tile")),
      tileSize: absValue(child(element, "TileSize")) ?? 0, edgeSize: absValue(child(element, "EdgeSize")) ?? 0,
      insets: inset(child(element, "BackgroundInsets")) ?? { left: 0, right: 0, top: 0, bottom: 0 },
      color: color(child(element, "Color")) ?? { r: 1, g: 1, b: 1, a: 1 },
      borderColor: color(child(element, "BorderColor")) ?? { r: 1, g: 1, b: 1, a: 1 },
    };
  }

  // ------------------------------------------------------------------ regions

  #regionCommon(region: Region, element: XmlElement, parent: Frame): void {
    const a = element.attributes;
    if (a.has("hidden")) region.shown = !bool(a.get("hidden"));
    if (bool(a.get("setAllPoints"))) this.#setAllPoints(region);
    if (a.has("alpha")) region.alpha = number(a.get("alpha"), 1);
    const size = dimension(child(element, "Size"));
    if (size) { region.width = size.x; region.height = size.y; }
    const anchors = child(element, "Anchors");
    if (anchors) this.#anchors(region, anchors, parent);
  }

  #texture(element: XmlElement, parent: Frame, layer: DrawLayer, file: string): Texture | undefined {
    if (bool(element.attributes.get("virtual"))) {
      this.#template(element, file);
      return undefined;
    }
    const texture = this.#runtime.newTexture(this.#name(element.attributes.get("name"), parent), parent);
    this.#parentKey(texture, parent, element, file);
    texture.layer = layer;
    for (const source of [...this.#inheritance(element.attributes.get("inherits"), file, element).map((t) => t.element), element]) {
      this.#regionCommon(texture, source, parent);
      const a = source.attributes;
      if (a.has("file")) texture.file = a.get("file");
      if (a.has("alphaMode")) texture.blendMode = a.get("alphaMode")!.toUpperCase();
      const coords = child(source, "TexCoords");
      if (coords) {
        const side = (name: string, fallback: number) => number(coords.attributes.get(name), fallback);
        const [left, right, top, bottom] = [side("left", 0), side("right", 1), side("top", 0), side("bottom", 1)];
        texture.texCoord = [left, top, left, bottom, right, top, right, bottom];
      }
      const tint = color(child(source, "Color"));
      if (tint) {
        if (texture.file) texture.vertexColor = tint;
        else texture.solid = tint;
      }
      const gradient = child(source, "Gradient");
      if (gradient) {
        texture.gradient = {
          orientation: (gradient.attributes.get("orientation") ?? "HORIZONTAL").toUpperCase(),
          min: color(child(gradient, "MinColor")) ?? { r: 1, g: 1, b: 1, a: 1 },
          max: color(child(gradient, "MaxColor")) ?? { r: 1, g: 1, b: 1, a: 1 },
        };
      }
    }
    return texture;
  }

  #fontString(element: XmlElement, parent: Frame, layer: DrawLayer, file: string): FontString | undefined {
    if (bool(element.attributes.get("virtual"))) {
      this.#template(element, file);
      return undefined;
    }
    const text = this.#runtime.newFontString(this.#name(element.attributes.get("name"), parent), parent);
    this.#parentKey(text, parent, element, file);
    text.layer = layer;
    const inherits = element.attributes.get("inherits");
    const font = this.#lookupFont(inherits);
    if (font) text.font.parentFont = font;
    for (const source of [...this.#inheritance(font ? undefined : inherits, file, element).map((t) => t.element), element]) {
      // A FontString template may itself inherit a font object (WatchFontTemplate: GameFontHighlight);
      // that font object is the font string's font, as if it had named it.
      const templateFont = source !== element ? this.#lookupFont(source.attributes.get("inherits")) : undefined;
      if (templateFont) text.font.parentFont = templateFont;
      this.#regionCommon(text, source, parent);
      this.#fontProperties(text.font, source, file, true);
      const a = source.attributes;
      if (a.has("text")) text.text = this.#text(a.get("text")!);
      if (a.has("nonspacewrap")) text.nonSpaceWrap = bool(a.get("nonspacewrap"));
      if (a.has("maxLines")) text.maxLines = number(a.get("maxLines"));
    }
    return text;
  }

  // ------------------------------------------------------------------ fonts

  #lookupFont(name: string | undefined): FontObject | undefined {
    const first = name?.split(",")[0]?.trim();
    return first ? this.#fonts.get(first.toLowerCase()) : undefined;
  }

  #font(element: XmlElement, file: string): void {
    const name = element.attributes.get("name");
    const font = this.#runtime.newFont(name);
    if (name) this.#fonts.set(name.toLowerCase(), font);
    this.#fontProperties(font, element, file);
  }

  /** Font attributes and children; `skipInherits` when the caller already resolved `inherits`. */
  #fontProperties(font: FontObject, element: XmlElement, file: string, skipInherits = false): void {
    const a = element.attributes;
    if (!skipInherits && a.has("inherits")) {
      const parent = this.#lookupFont(a.get("inherits"));
      if (parent) font.parentFont = parent;
      else this.#warn(file, element, `unknown font "${a.get("inherits")}"`);
    }
    if (a.has("font")) font.props.file = a.get("font");
    if (a.has("outline")) {
      const outline = a.get("outline")!.toUpperCase();
      font.props.flags = outline === "NORMAL" ? "OUTLINE" : outline === "THICK" ? "THICKOUTLINE" : "";
    }
    if (bool(a.get("monochrome"))) font.props.flags = `${font.props.flags ? `${font.props.flags}, ` : ""}MONOCHROME`;
    if (a.has("justifyH")) font.props.justifyH = a.get("justifyH")!.toUpperCase();
    if (a.has("justifyV")) font.props.justifyV = a.get("justifyV")!.toUpperCase();
    if (a.has("spacing")) font.props.spacing = number(a.get("spacing"));
    const height = absValue(child(element, "FontHeight"));
    if (height !== undefined) font.props.height = height;
    const tint = color(child(element, "Color"));
    if (tint) font.props.color = tint;
    const shadow = child(element, "Shadow");
    if (shadow) {
      font.props.shadowColor = color(child(shadow, "Color")) ?? { r: 0, g: 0, b: 0, a: 1 };
      font.props.shadowOffset = dimension(child(shadow, "Offset")) ?? { x: 0, y: 0 };
    }
  }

  // ------------------------------------------------------------------ CreateHooks (CreateFrame & co.)

  /** Whether CreateFrame knows the type (in any case: "BUTTON", "Button"). */
  knowsType(typeName: string): boolean {
    return WIDGET_TYPES.some((known) => known.toLowerCase() === typeName.toLowerCase());
  }

  createFrame(typeName: string, name: string | undefined, parent: Frame | undefined, inherits: string | undefined, id?: string): Frame {
    const type = WIDGET_TYPES.find((known) => known.toLowerCase() === typeName.toLowerCase());
    if (!type) throw new Error(`CreateFrame: Unknown frame type '${typeName}'`);
    const frame = this.#runtime.newFrame(type as WidgetType, this.#name(name, parent), parent);
    const attributes = new Map<string, string>();
    if (inherits) attributes.set("inherits", inherits);
    if (id !== undefined) attributes.set("id", id);
    const element: XmlElement = { name: type, attributes, children: [], text: "", line: 0 };
    this.#applyFrame(frame, element, "CreateFrame");
    this.#runtime.callScript(frame, "OnLoad");
    return frame;
  }

  createTexture(parent: Frame, name: string | undefined, layer: DrawLayer, inherits: string | undefined): Texture {
    const element: XmlElement = { name: "Texture", attributes: new Map([...(name ? [["name", name]] : []), ...(inherits ? [["inherits", inherits]] : [])] as [string, string][]), children: [], text: "", line: 0 };
    return this.#texture(element, parent, layer, "CreateTexture")!;
  }

  createFontString(parent: Frame, name: string | undefined, layer: DrawLayer, inherits: string | undefined): FontString {
    const element: XmlElement = { name: "FontString", attributes: new Map([...(name ? [["name", name]] : []), ...(inherits ? [["inherits", inherits]] : [])] as [string, string][]), children: [], text: "", line: 0 };
    return this.#fontString(element, parent, layer, "CreateFontString")!;
  }
}
