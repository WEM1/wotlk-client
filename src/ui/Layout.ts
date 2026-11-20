// Positions and sizes of regions from their anchors, as the client lays out its interface.
//
// Coordinates are interface units with the origin at the bottom left, y up; the screen is 768 units
// high and as wide as its aspect ratio makes it. A region's own sizes and anchor offsets are in its
// effective scale and are multiplied by it here. A region without anchors has no position and is not
// drawn (the client draws only placed regions).

import { FontString, Frame, type Anchor, type FramePoint, type Region } from "./objects.ts";

export interface Rect { left: number; bottom: number; width: number; height: number }

/** Text measurement (the renderer measures with the client's fonts; tests use a stand-in). */
export interface TextMeasure {
  /** Width of `text` in interface units at font height `height`, before scale. */
  width(text: FontString): number;
  /** Height of the font string's text before scale (line height times lines). */
  height(text: FontString, width: number | undefined): number;
}

const HORIZONTAL: Readonly<Record<FramePoint, "left" | "right" | "center">> = {
  TOPLEFT: "left", LEFT: "left", BOTTOMLEFT: "left", TOPRIGHT: "right", RIGHT: "right", BOTTOMRIGHT: "right",
  TOP: "center", CENTER: "center", BOTTOM: "center",
};
const VERTICAL: Readonly<Record<FramePoint, "top" | "bottom" | "middle">> = {
  TOPLEFT: "top", TOP: "top", TOPRIGHT: "top", BOTTOMLEFT: "bottom", BOTTOM: "bottom", BOTTOMRIGHT: "bottom",
  LEFT: "middle", CENTER: "middle", RIGHT: "middle",
};

/** The point `point` of `rect`. */
export function pointOf(rect: Rect, point: FramePoint): { x: number; y: number } {
  const h = HORIZONTAL[point];
  const v = VERTICAL[point];
  return {
    x: h === "left" ? rect.left : h === "right" ? rect.left + rect.width : rect.left + rect.width / 2,
    y: v === "bottom" ? rect.bottom : v === "top" ? rect.bottom + rect.height : rect.bottom + rect.height / 2,
  };
}

export class Layout {
  /** The screen in interface units. */
  screen: Rect;
  readonly #measure: TextMeasure;
  readonly #lookup: (name: string) => Region | undefined;
  readonly #cache = new Map<Region, Rect | null>();
  readonly #resolving = new Set<Region>();

  constructor(screen: Rect, measure: TextMeasure, lookup: (name: string) => Region | undefined) {
    this.screen = screen;
    this.#measure = measure;
    this.#lookup = lookup;
  }

  /** Forget every computed rectangle (call once per frame, before drawing). */
  invalidate(): void {
    this.#cache.clear();
  }

  /** The scale a region's own numbers are in. */
  scaleOf(region: Region): number {
    const frame = region instanceof Frame ? region : region.parent;
    return frame ? frame.effectiveScale() : 1;
  }

  /** The region's rectangle in screen units, or `undefined` when it has no position. */
  rect(region: Region): Rect | undefined {
    const cached = this.#cache.get(region);
    if (cached !== undefined) return cached ?? undefined;
    if (this.#resolving.has(region)) return undefined; // an anchor cycle: unplaced, as in the client
    this.#resolving.add(region);
    const rect = this.#compute(region);
    this.#resolving.delete(region);
    this.#cache.set(region, rect ?? null);
    return rect;
  }

  #relativeRect(region: Region, anchor: Anchor): Rect | undefined {
    let target = anchor.relativeTo;
    if (!target && anchor.relativeName) {
      target = this.#lookup(anchor.relativeName);
      if (target) {
        anchor.relativeTo = target;
        anchor.relativeName = undefined;
      } else return undefined;
    }
    if (!target) return region.parent && !anchor.relativeToScreen ? this.rect(region.parent) : this.screen;
    return this.rect(target);
  }

  #compute(region: Region): Rect | undefined {
    if (region.anchors.length === 0) return this.#scrollChildRect(region);
    const scale = this.scaleOf(region);
    let left: number | undefined;
    let right: number | undefined;
    let centerX: number | undefined;
    let top: number | undefined;
    let bottom: number | undefined;
    let middleY: number | undefined;
    for (const anchor of region.anchors) {
      const relative = this.#relativeRect(region, anchor);
      if (!relative) return undefined;
      const at = pointOf(relative, anchor.relativePoint);
      const x = at.x + anchor.x * scale;
      const y = at.y + anchor.y * scale;
      const h = HORIZONTAL[anchor.point];
      const v = VERTICAL[anchor.point];
      if (h === "left") left = x; else if (h === "right") right = x; else centerX = x;
      if (v === "top") top = y; else if (v === "bottom") bottom = y; else middleY = y;
    }

    let width: number;
    let x: number;
    if (left !== undefined && right !== undefined) {
      x = left;
      width = right - left;
    } else {
      width = this.#ownWidth(region) * scale;
      x = left ?? (right !== undefined ? right - width : centerX !== undefined ? centerX - width / 2 : 0);
    }
    let height: number;
    let y: number;
    if (top !== undefined && bottom !== undefined) {
      y = bottom;
      height = top - bottom;
    } else {
      height = this.#ownHeight(region, width / scale) * scale;
      y = bottom ?? (top !== undefined ? top - height : middleY !== undefined ? middleY - height / 2 : 0);
    }
    return { left: x, bottom: y, width, height };
  }

  /**
   * A scroll frame's child without anchors of its own: the engine puts its top left at the scroll
   * frame's, moved by the scroll offsets (up by the vertical scroll, left by the horizontal).
   */
  #scrollChildRect(region: Region): Rect | undefined {
    const parent = region.parent;
    if (!(region instanceof Frame) || !parent || parent.type !== "ScrollFrame" || parent.state.get("scrollChild") !== region) return undefined;
    const outer = this.rect(parent);
    if (!outer) return undefined;
    const scale = this.scaleOf(region);
    const width = region.width * scale;
    const height = region.height * scale;
    const left = outer.left - ((parent.state.get("HorizontalScroll") as number | undefined) ?? 0) * scale;
    const top = outer.bottom + outer.height + ((parent.state.get("VerticalScroll") as number | undefined) ?? 0) * scale;
    return { left, bottom: top - height, width, height };
  }

  /** A font string without a set width is as wide as its text. */
  #ownWidth(region: Region): number {
    if (region.width > 0 || !(region instanceof FontString)) return region.width;
    return this.#measure.width(region);
  }

  #ownHeight(region: Region, width: number): number {
    if (region.height > 0 || !(region instanceof FontString)) return region.height;
    return this.#measure.height(region, width > 0 ? width : undefined);
  }
}
