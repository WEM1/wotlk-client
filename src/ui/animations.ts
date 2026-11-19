// Animation groups and animations (3.3.5a): timing, order, looping, smoothing and scripts, applied to
// the group's region every frame. A group plays its animations order by order; an order lasts as
// long as its longest animation (start delay, duration, end delay). Effects hold only while playing:
// when a group stops or finishes, its region is as before.
//
// Alpha is drawn (FrameXML uses Alpha and the plain Animation as a timer). Scale, Translate and
// Rotation are timed and keep their values; nothing draws them yet.

import type { Lua } from "../lua/Lua.ts";
import { ANIMATION_TYPES, Animation, AnimationGroup, Region, type AnimationType, type Looping } from "./objects.ts";
import type { UiRuntime } from "./UiRuntime.ts";

function smooth(progress: number, smoothing: string): number {
  switch (smoothing) {
    case "IN": return progress * progress;
    case "OUT": return 1 - (1 - progress) * (1 - progress);
    case "IN_OUT": return progress * progress * (3 - 2 * progress);
    default: return progress;
  }
}

const span = (animation: Animation) => animation.startDelay + animation.duration + animation.endDelay;

/** How far an animation is `time` seconds into its own span (0 before its delay, 1 after its duration). */
function progressAt(animation: Animation, time: number): number {
  if (animation.duration <= 0) return time >= animation.startDelay ? 1 : 0;
  return Math.min(1, Math.max(0, (time - animation.startDelay) / animation.duration));
}

export class Animator {
  readonly #runtime: UiRuntime;
  readonly #groups = new Set<AnimationGroup>();
  readonly #single = new Set<Animation>();

  constructor(runtime: UiRuntime) {
    this.#runtime = runtime;
  }

  /** The orders of a group, each with its animations and its length. */
  #phases(group: AnimationGroup): { animations: Animation[]; length: number }[] {
    const byOrder = new Map<number, Animation[]>();
    for (const animation of group.animations) byOrder.set(animation.order, [...byOrder.get(animation.order) ?? [], animation]);
    return [...byOrder.entries()].sort((a, b) => a[0] - b[0])
      .map(([, animations]) => ({ animations, length: Math.max(0, ...animations.map(span)) }));
  }

  duration(group: AnimationGroup): number {
    return this.#phases(group).reduce((total, phase) => total + phase.length, 0);
  }

  play(group: AnimationGroup): void {
    if (group.playing && !group.paused) return;
    const resumed = group.paused;
    group.playing = true;
    group.paused = false;
    group.done = false;
    group.finishing = false;
    if (!resumed) {
      group.elapsed = 0;
      group.reverse = false;
      this.#runtime.callScript(group, "OnPlay");
      for (const animation of group.animations) this.#runtime.callScript(animation, "OnPlay");
    }
    this.#groups.add(group);
    this.#apply(group);
  }

  stop(group: AnimationGroup): void {
    if (!group.playing) return;
    this.#end(group);
    for (const animation of group.animations) this.#runtime.callScript(animation, "OnStop", false);
    this.#runtime.callScript(group, "OnStop", false);
  }

  pause(group: AnimationGroup): void {
    if (!group.playing || group.paused) return;
    group.paused = true;
    this.#runtime.callScript(group, "OnPause");
  }

  playSingle(animation: Animation): void {
    animation.playing = true;
    animation.paused = false;
    animation.done = false;
    animation.elapsed = 0;
    this.#single.add(animation);
    this.#runtime.callScript(animation, "OnPlay");
    this.#applySingle(animation);
  }

  stopSingle(animation: Animation): void {
    if (!animation.playing) return;
    this.#endSingle(animation);
    this.#runtime.callScript(animation, "OnStop", false);
  }

  update(elapsed: number): void {
    for (const group of [...this.#groups]) {
      if (group.paused) continue;
      const total = this.duration(group);
      group.elapsed += elapsed;
      for (const animation of group.animations) this.#runtime.callScript(animation, "OnUpdate", elapsed);
      this.#runtime.callScript(group, "OnUpdate", elapsed);
      if (!group.playing) continue; // a script stopped it
      if (group.elapsed >= total) {
        if (group.looping === "NONE" || group.finishing) {
          this.#end(group);
          group.done = true;
          for (const animation of group.animations) this.#runtime.callScript(animation, "OnFinished", false);
          this.#runtime.callScript(group, "OnFinished", false);
          continue;
        }
        group.elapsed = total > 0 ? group.elapsed % total : 0;
        if (group.looping === "BOUNCE") group.reverse = !group.reverse;
        this.#runtime.callScript(group, "OnLoop", group.reverse ? "REVERSE" : "FORWARD");
      }
      this.#apply(group);
    }
    for (const animation of [...this.#single]) {
      if (animation.paused) continue;
      animation.elapsed += elapsed;
      this.#runtime.callScript(animation, "OnUpdate", elapsed);
      if (!animation.playing) continue;
      if (animation.elapsed >= span(animation)) {
        this.#endSingle(animation);
        animation.done = true;
        this.#runtime.callScript(animation, "OnFinished", false);
        continue;
      }
      this.#applySingle(animation);
    }
  }

  /** Progress of each animation of a playing group, at its current time and direction. */
  progress(group: AnimationGroup): Map<Animation, number> {
    const result = new Map<Animation, number>();
    const total = this.duration(group);
    let time = group.reverse ? total - group.elapsed : group.elapsed;
    for (const phase of this.#phases(group)) {
      for (const animation of phase.animations) result.set(animation, progressAt(animation, Math.max(0, time)));
      time -= phase.length;
    }
    return result;
  }

  #apply(group: AnimationGroup): void {
    this.#reset(group.parent);
  }

  #applySingle(animation: Animation): void {
    this.#reset(animation.group.parent);
  }

  /** The region's animation alpha from every group and lone animation playing on it. */
  #reset(region: Region): void {
    let alpha = 0;
    for (const group of region.animationGroups) {
      if (group.playing) {
        for (const [animation, progress] of this.progress(group)) {
          if (animation.type === "Alpha") alpha += animation.change * smooth(progress, animation.smoothing);
        }
      }
      for (const animation of group.animations) {
        if (animation.playing && animation.type === "Alpha") {
          alpha += animation.change * smooth(progressAt(animation, animation.elapsed), animation.smoothing);
        }
      }
    }
    region.animationAlpha = alpha;
  }

  #end(group: AnimationGroup): void {
    group.playing = false;
    group.paused = false;
    group.elapsed = 0;
    this.#groups.delete(group);
    this.#reset(group.parent);
  }

  #endSingle(animation: Animation): void {
    animation.playing = false;
    animation.paused = false;
    this.#single.delete(animation);
    this.#reset(animation.group.parent);
  }
}

const LOOPING: readonly Looping[] = ["NONE", "REPEAT", "BOUNCE"];

export function newAnimationGroup(runtime: UiRuntime, parent: Region, name: string | undefined): AnimationGroup {
  const group = runtime.register(new AnimationGroup(name, parent));
  parent.animationGroups.push(group);
  return group;
}

export function newAnimation(runtime: UiRuntime, group: AnimationGroup, type: AnimationType, name: string | undefined): Animation {
  const animation = runtime.register(new Animation(type, name, group));
  group.animations.push(animation);
  return animation;
}

export function isAnimationType(value: string): value is AnimationType {
  return (ANIMATION_TYPES as readonly string[]).includes(value);
}

export function installAnimationMethods(runtime: UiRuntime): void {
  const animator = runtime.animator;
  const group = (name: string, method: (self: AnimationGroup, vm: Lua) => number) =>
    runtime.defineMethod<AnimationGroup>("AnimationGroup", name, (_rt, self, vm) => method(self, vm));
  const anim = (ancestor: string, name: string, method: (self: Animation, vm: Lua) => number) =>
    runtime.defineMethod<Animation>(ancestor, name, (_rt, self, vm) => method(self, vm));
  const none = 0;
  const bool = (vm: Lua, value: boolean) => { vm.pushBoolean(value); return 1; };
  const number = (vm: Lua, value: number) => { vm.pushNumber(value); return 1; };

  // ---------------------------------------------------------------- regions make groups
  runtime.defineMethod<Region>("Region", "CreateAnimationGroup", (_rt, self, vm) => {
    const name = vm.toString(2);
    runtime.pushObject(newAnimationGroup(runtime, self, name?.replace(/\$parent/gi, self.name ?? "")));
    return 1;
  });
  runtime.defineMethod<Region>("Region", "GetAnimationGroups", (_rt, self) => {
    for (const each of self.animationGroups) runtime.pushObject(each);
    return self.animationGroups.length;
  });
  runtime.defineMethod<Region>("Region", "StopAnimating", (_rt, self) => {
    for (const each of self.animationGroups) animator.stop(each);
    return none;
  });
  runtime.defineMethod<Region>("Region", "IsAnimating", (_rt, self, vm) => bool(vm, self.animationGroups.some((each) => each.playing)));

  // ---------------------------------------------------------------- groups
  group("Play", (self) => { animator.play(self); return none; });
  group("Stop", (self) => { animator.stop(self); return none; });
  group("Pause", (self) => { animator.pause(self); return none; });
  group("Finish", (self) => { self.finishing = true; return none; });
  group("IsPlaying", (self, vm) => bool(vm, self.playing && !self.paused));
  group("IsPaused", (self, vm) => bool(vm, self.paused));
  group("IsDone", (self, vm) => bool(vm, self.done));
  group("IsPendingFinish", (self, vm) => bool(vm, self.finishing));
  group("GetProgress", (self, vm) => {
    const total = animator.duration(self);
    return number(vm, total > 0 ? Math.min(1, self.elapsed / total) : 0);
  });
  group("GetDuration", (self, vm) => number(vm, animator.duration(self)));
  group("SetLooping", (self, vm) => {
    const looping = (vm.toString(2) ?? "NONE").toUpperCase();
    if ((LOOPING as readonly string[]).includes(looping)) self.looping = looping as Looping;
    return none;
  });
  group("GetLooping", (self, vm) => { vm.pushString(self.looping); return 1; });
  group("GetLoopState", (self, vm) => { vm.pushString(!self.playing ? "NONE" : self.reverse ? "REVERSE" : "FORWARD"); return 1; });
  group("GetAnimations", (self) => {
    for (const each of self.animations) runtime.pushObject(each);
    return self.animations.length;
  });
  group("CreateAnimation", (self, vm) => {
    const type = vm.toString(2) ?? "Animation";
    const canonical = ANIMATION_TYPES.find((each) => each.toLowerCase() === type.toLowerCase());
    if (!canonical) return vm.raise(`CreateAnimation: unknown animation type ${type}`);
    runtime.pushObject(newAnimation(runtime, self, canonical, vm.toString(3)?.replace(/\$parent/gi, self.name ?? self.parent.name ?? "")));
    return 1;
  });
  group("GetParent", (self) => { runtime.pushObject(self.parent); return 1; });
  group("SetInitialOffset", (self, vm) => { self.initialOffset = { x: vm.toNumber(2) ?? 0, y: vm.toNumber(3) ?? 0 }; return none; });
  group("GetInitialOffset", (self, vm) => { vm.pushNumber(self.initialOffset.x); vm.pushNumber(self.initialOffset.y); return 2; });

  // ---------------------------------------------------------------- animations
  anim("Animation", "Play", (self) => { animator.playSingle(self); return none; });
  anim("Animation", "Stop", (self) => { animator.stopSingle(self); return none; });
  anim("Animation", "Pause", (self) => { self.paused = true; return none; });
  anim("Animation", "IsPlaying", (self, vm) => bool(vm, (self.playing && !self.paused) || (self.group.playing && !self.group.paused)));
  anim("Animation", "IsPaused", (self, vm) => bool(vm, self.paused || self.group.paused));
  anim("Animation", "IsStopped", (self, vm) => bool(vm, !self.playing && !self.group.playing));
  anim("Animation", "IsDone", (self, vm) => bool(vm, self.done || self.group.done));
  anim("Animation", "IsDelaying", (self, vm) => {
    const time = self.playing ? self.elapsed : self.group.playing ? self.elapsed : 0;
    return bool(vm, (self.playing || self.group.playing) && time < self.startDelay);
  });
  anim("Animation", "GetElapsed", (self, vm) => number(vm, self.elapsed));
  const progressOf = (self: Animation) => self.playing ? progressAt(self, self.elapsed) : animator.progress(self.group).get(self) ?? 0;
  anim("Animation", "GetProgress", (self, vm) => number(vm, progressOf(self)));
  anim("Animation", "GetSmoothProgress", (self, vm) => number(vm, smooth(progressOf(self), self.smoothing)));
  anim("Animation", "GetProgressWithDelay", (self, vm) => number(vm, span(self) > 0 ? Math.min(1, self.elapsed / span(self)) : 0));
  anim("Animation", "SetDuration", (self, vm) => { self.duration = vm.toNumber(2) ?? 0; return none; });
  anim("Animation", "GetDuration", (self, vm) => number(vm, self.duration));
  anim("Animation", "SetStartDelay", (self, vm) => { self.startDelay = vm.toNumber(2) ?? 0; return none; });
  anim("Animation", "GetStartDelay", (self, vm) => number(vm, self.startDelay));
  anim("Animation", "SetEndDelay", (self, vm) => { self.endDelay = vm.toNumber(2) ?? 0; return none; });
  anim("Animation", "GetEndDelay", (self, vm) => number(vm, self.endDelay));
  anim("Animation", "SetOrder", (self, vm) => { self.order = vm.toNumber(2) ?? 1; return none; });
  anim("Animation", "GetOrder", (self, vm) => number(vm, self.order));
  anim("Animation", "SetSmoothing", (self, vm) => { self.smoothing = (vm.toString(2) ?? "NONE").toUpperCase(); return none; });
  anim("Animation", "GetSmoothing", (self, vm) => { vm.pushString(self.smoothing); return 1; });
  anim("Animation", "SetMaxFramerate", (self, vm) => { self.maxFramerate = vm.toNumber(2) ?? 0; return none; });
  anim("Animation", "GetMaxFramerate", (self, vm) => number(vm, self.maxFramerate));
  anim("Animation", "GetParent", (self) => { runtime.pushObject(self.group); return 1; });
  anim("Animation", "GetRegionParent", (self) => { runtime.pushObject(self.group.parent); return 1; });
  anim("Alpha", "SetChange", (self, vm) => { self.change = vm.toNumber(2) ?? 0; return none; });
  anim("Alpha", "GetChange", (self, vm) => number(vm, self.change));
  anim("Scale", "SetScale", (self, vm) => { self.scale = { x: vm.toNumber(2) ?? 1, y: vm.toNumber(3) ?? 1 }; return none; });
  anim("Scale", "GetScale", (self, vm) => { vm.pushNumber(self.scale.x); vm.pushNumber(self.scale.y); return 2; });
  anim("Translate", "SetOffset", (self, vm) => { self.offset = { x: vm.toNumber(2) ?? 0, y: vm.toNumber(3) ?? 0 }; return none; });
  anim("Translate", "GetOffset", (self, vm) => { vm.pushNumber(self.offset.x); vm.pushNumber(self.offset.y); return 2; });
  anim("Rotation", "SetDegrees", (self, vm) => { self.degrees = vm.toNumber(2) ?? 0; return none; });
  anim("Rotation", "GetDegrees", (self, vm) => number(vm, self.degrees));
  anim("Rotation", "SetRadians", (self, vm) => { self.degrees = (vm.toNumber(2) ?? 0) * 180 / Math.PI; return none; });
  anim("Rotation", "GetRadians", (self, vm) => number(vm, self.degrees * Math.PI / 180));
  for (const type of ["Scale", "Rotation"]) {
    anim(type, "SetOrigin", (self, vm) => { self.origin = { point: (vm.toString(2) ?? "CENTER").toUpperCase(), x: vm.toNumber(3) ?? 0, y: vm.toNumber(4) ?? 0 }; return none; });
    anim(type, "GetOrigin", (self, vm) => { vm.pushString(self.origin.point); vm.pushNumber(self.origin.x); vm.pushNumber(self.origin.y); return 3; });
  }
}
