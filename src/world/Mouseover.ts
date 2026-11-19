// The unit under the pointer in the 3D world: the "mouseover" token, UPDATE_MOUSEOVER_UNIT and the
// engine's world tooltip. On a new unit the engine anchors GameTooltip where its
// OnTooltipSetDefaultAnchor script says (GameTooltip_SetDefaultAnchor: the screen's bottom right) and
// fills it with SetUnit("mouseover"); when the pointer leaves the unit the tooltip fades out.
// UPDATE_MOUSEOVER_UNIT fires for a new unit only, not for leaving one (not measured yet).

import type { UiRuntime } from "../ui/UiRuntime.ts";
import { Frame } from "../ui/objects.ts";
import type { WorldState } from "./WorldState.ts";

export interface MouseoverHost {
  readonly world: WorldState;
  readonly runtime: UiRuntime;
  emit(event: string): void;
  log(message: string, error: unknown): void;
}

export class Mouseover {
  readonly #host: MouseoverHost;

  constructor(host: MouseoverHost) {
    this.#host = host;
  }

  /** The pointer is over this unit now, or over none. */
  set(guid: bigint | undefined): void {
    const { world } = this.#host;
    if (guid === world.mouseover) return;
    if (world.mouseover !== undefined) this.#lua(`if GameTooltip:IsUnit("mouseover") then GameTooltip:FadeOut() end`);
    world.mouseover = guid;
    if (guid === undefined) return;
    this.#host.emit("UPDATE_MOUSEOVER_UNIT");
    const tooltip = this.#tooltip();
    if (!tooltip) return;
    this.#host.runtime.callScript(tooltip, "OnTooltipSetDefaultAnchor");
    this.#lua(`GameTooltip:SetUnit("mouseover")`);
  }

  /** The unit's name or creature data arrived after the tooltip was built: it is built again where it stands. */
  refresh(): void {
    if (this.#host.world.mouseover === undefined) return;
    this.#lua(`if GameTooltip:IsUnit("mouseover") and GameTooltip:IsShown() then GameTooltip:SetUnit("mouseover") end`);
  }

  /** A unit left the client's view: if the pointer was on it, it is on nothing now. */
  forget(guid: bigint): void {
    if (guid === this.#host.world.mouseover) this.set(undefined);
  }

  #tooltip(): Frame | undefined {
    const { runtime } = this.#host;
    runtime.lua.getGlobal("GameTooltip");
    const object = runtime.objectAt(-1);
    runtime.lua.pop(1);
    return object instanceof Frame ? object : undefined;
  }

  #lua(code: string): void {
    try {
      this.#host.runtime.lua.run(code, "=mouseover");
    } catch (error) {
      this.#host.log("mouseover tooltip", error);
    }
  }
}
