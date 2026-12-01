// The interface's objects as the client models them: regions (textures, font strings) inside frames,
// frames inside frames, and font objects. Plain data; behavior lives in UiRuntime.ts and methods.ts.

export const FRAME_POINTS = ["TOPLEFT", "TOP", "TOPRIGHT", "LEFT", "CENTER", "RIGHT", "BOTTOMLEFT", "BOTTOM", "BOTTOMRIGHT"] as const;
export type FramePoint = (typeof FRAME_POINTS)[number];

export const STRATA = ["BACKGROUND", "LOW", "MEDIUM", "HIGH", "DIALOG", "FULLSCREEN", "FULLSCREEN_DIALOG", "TOOLTIP"] as const;
export type FrameStrata = (typeof STRATA)[number];

export const DRAW_LAYERS = ["BACKGROUND", "BORDER", "ARTWORK", "OVERLAY", "HIGHLIGHT"] as const;
export type DrawLayer = (typeof DRAW_LAYERS)[number];

export interface Anchor {
  point: FramePoint;
  /** The region this anchor is relative to; `undefined` means the parent (or the screen). */
  relativeTo: Region | undefined;
  /** Relative to the screen itself (a frame being moved, frameMoving.ts), not the parent. */
  relativeToScreen?: boolean;
  /** A `relativeTo` name that did not exist yet when the anchor was made; resolved at layout. */
  relativeName?: string | undefined;
  relativePoint: FramePoint;
  x: number;
  y: number;
}

export interface Color { r: number; g: number; b: number; a: number }

export const WIDGET_TYPES = [
  "Frame", "Button", "CheckButton", "EditBox", "ScrollFrame", "Slider", "SimpleHTML", "StatusBar",
  "Model", "PlayerModel", "DressUpModel", "ModelFFX", "MovieFrame", "MessageFrame", "ScrollingMessageFrame",
  "ColorSelect", "Cooldown", "GameTooltip", "WorldFrame", "Minimap", "QuestPOIFrame", "TabardModel",
] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];
export const ANIMATION_TYPES = ["Animation", "Alpha", "Scale", "Translate", "Rotation"] as const;
export type AnimationType = (typeof ANIMATION_TYPES)[number];
export type ObjectType = WidgetType | "Texture" | "FontString" | "Font" | "AnimationGroup" | AnimationType;

/** Every interface object; `ref` is its Lua table in the registry, `pointer` that table's address. */
export abstract class UiObject {
  readonly type: ObjectType;
  name: string | undefined;
  ref = -1;
  pointer = 0;

  constructor(type: ObjectType, name: string | undefined) {
    this.type = type;
    this.name = name;
  }
}

/** Font properties a Font object or a FontString carries; undefined means "from the inherited font". */
export interface FontProperties {
  file?: string | undefined;
  height?: number | undefined;
  flags?: string | undefined;
  color?: Color | undefined;
  shadowColor?: Color | undefined;
  shadowOffset?: { x: number; y: number } | undefined;
  spacing?: number | undefined;
  justifyH?: string | undefined;
  justifyV?: string | undefined;
}

export class FontObject extends UiObject {
  readonly props: FontProperties = {};
  /** The font this one inherits from (`inherits` or `SetFontObject`). */
  parentFont: FontObject | undefined;

  constructor(name: string | undefined) {
    super("Font", name);
  }

  resolve<K extends keyof FontProperties>(key: K): FontProperties[K] {
    for (let font: FontObject | undefined = this; font; font = font.parentFont) {
      if (font.props[key] !== undefined) return font.props[key];
    }
    return undefined;
  }
}

/** An object with script handlers (frames, animation groups, animations). */
export interface ScriptObject extends UiObject {
  /** Script handler name → Lua function reference. */
  readonly scripts: Map<string, number>;
}

export abstract class Region extends UiObject {
  parent: Frame | undefined;
  anchors: Anchor[] = [];
  width = 0;
  height = 0;
  shown = true;
  alpha = 1;
  /** What playing Alpha animations add to the alpha (they change it relatively, and stop changing it when they stop). */
  animationAlpha = 0;
  readonly animationGroups: AnimationGroup[] = [];

  isVisible(): boolean {
    for (let region: Region | undefined = this; region; region = region.parent) if (!region.shown) return false;
    return true;
  }
}

export class Texture extends Region {
  layer: DrawLayer = "ARTWORK";
  file: string | undefined;
  /** Solid color texture (`SetTexture(r, g, b, a)`), when set. */
  solid: Color | undefined;
  /** The unit whose portrait it shows (SetPortraitTexture), when set. */
  portrait: bigint | undefined;
  /** Its file shown cut round (SetPortraitToTexture, Wow.exe 0x619330's round copy). */
  round = false;
  /** UL, LL, UR, LR corners as (x, y) pairs. */
  texCoord: number[] = [0, 0, 0, 1, 1, 0, 1, 1];
  vertexColor: Color = { r: 1, g: 1, b: 1, a: 1 };
  blendMode = "BLEND";
  desaturated = false;
  gradient: { orientation: string; min: Color; max: Color } | undefined;
  /** An image the client makes itself instead of a file: a ColorSelect's wheel or value bar (colorSelect.ts). */
  generated: "colorWheel" | "colorValue" | undefined = undefined;

  constructor(name: string | undefined) {
    super("Texture", name);
  }
}

export class FontString extends Region {
  layer: DrawLayer = "ARTWORK";
  text = "";
  readonly font = new FontObject(undefined);
  nonSpaceWrap = false;
  maxLines = 0;
  wordWrap = true;
  /** SetAlphaGradient(start, length): characters before `start` show, the next `length` fade out, the rest are hidden. */
  alphaGradient: { start: number; length: number } | undefined;

  constructor(name: string | undefined) {
    super("FontString", name);
  }
}

export type Looping = "NONE" | "REPEAT" | "BOUNCE";

export class AnimationGroup extends UiObject implements ScriptObject {
  readonly scripts = new Map<string, number>();
  readonly parent: Region;
  readonly animations: Animation[] = [];
  looping: Looping = "NONE";
  playing = false;
  paused = false;
  /** Seconds into the current pass. */
  elapsed = 0;
  /** BOUNCE plays every second pass backwards. */
  reverse = false;
  /** Finish(): stop at the end of the current pass. */
  finishing = false;
  done = false;
  initialOffset = { x: 0, y: 0 };

  constructor(name: string | undefined, parent: Region) {
    super("AnimationGroup", name);
    this.parent = parent;
  }
}

export class Animation extends UiObject implements ScriptObject {
  readonly scripts = new Map<string, number>();
  readonly group: AnimationGroup;
  duration = 0;
  order = 1;
  startDelay = 0;
  endDelay = 0;
  smoothing = "NONE";
  maxFramerate = 0;
  /** Alpha: the change in alpha at the end. */
  change = 0;
  /** Scale: the factors at the end; Translate: the offset; Rotation: the angle. Kept, not drawn. */
  scale = { x: 1, y: 1 };
  offset = { x: 0, y: 0 };
  degrees = 0;
  origin: { point: string; x: number; y: number } = { point: "CENTER", x: 0, y: 0 };
  /** Played on its own (Animation:Play) rather than by its group. */
  playing = false;
  paused = false;
  elapsed = 0;
  done = false;

  constructor(type: AnimationType, name: string | undefined, group: AnimationGroup) {
    super(type, name);
    this.group = group;
  }
}

export interface Backdrop {
  bgFile?: string | undefined;
  edgeFile?: string | undefined;
  tile: boolean;
  tileSize: number;
  edgeSize: number;
  insets: { left: number; right: number; top: number; bottom: number };
  color: Color;
  borderColor: Color;
}

export class Frame extends Region implements ScriptObject {
  readonly children: Frame[] = [];
  readonly regions: Region[] = [];
  /** Script handler name → Lua function reference. */
  readonly scripts = new Map<string, number>();
  readonly events = new Set<string>();
  /** RegisterAllEvents: every event, except those unregistered one by one since (`allEventsExcept`). */
  allEvents = false;
  readonly allEventsExcept = new Set<string>();
  strata: FrameStrata = "MEDIUM";
  level = 0;
  scale = 1;
  id = 0;
  toplevel = false;
  mouseEnabled = false;
  keyboardEnabled = false;
  mouseWheelEnabled = false;
  movable = false;
  clampedToScreen = false;
  hitRectInsets = { left: 0, right: 0, top: 0, bottom: 0 };
  backdrop: Backdrop | undefined;
  /** Arbitrary per-type state (button textures, edit box text, slider values, …). */
  readonly state = new Map<string, unknown>();

  constructor(type: WidgetType, name: string | undefined) {
    super(type, name);
    // Interactive widgets take the mouse without enableMouse, as in the client.
    this.mouseEnabled = type === "Button" || type === "CheckButton" || type === "EditBox" || type === "Slider";
  }

  effectiveScale(): number {
    let scale = 1;
    for (let frame: Frame | undefined = this; frame; frame = frame.parent) scale *= frame.scale;
    return scale;
  }
}

/** Which widget types inherit which method sets, as the client's object hierarchy. */
export function isA(type: ObjectType, ancestor: string): boolean {
  if (type === ancestor) return true;
  switch (ancestor) {
    case "UIObject": return true;
    case "ParentedObject": return true;
    case "ScriptObject": return (WIDGET_TYPES as readonly string[]).includes(type) || type === "AnimationGroup"
      || (ANIMATION_TYPES as readonly string[]).includes(type);
    case "Region": return (WIDGET_TYPES as readonly string[]).includes(type) || type === "Texture" || type === "FontString";
    case "Animation": return (ANIMATION_TYPES as readonly string[]).includes(type);
    case "LayeredRegion": return type === "Texture" || type === "FontString";
    case "FontInstance": return type === "Font" || type === "FontString" || type === "Button" || type === "CheckButton"
      || type === "EditBox" || type === "SimpleHTML" || type === "MessageFrame" || type === "ScrollingMessageFrame";
    case "Frame": return (WIDGET_TYPES as readonly string[]).includes(type);
    case "Button": return type === "CheckButton";
    case "Model": return type === "PlayerModel" || type === "DressUpModel" || type === "ModelFFX" || type === "TabardModel";
    case "PlayerModel": return type === "DressUpModel" || type === "TabardModel";
    default: return false;
  }
}
