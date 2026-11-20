// The tactics editor (owner, 20 Nov 2026: "gib mir einen einfachen und guten Weg, dir für jeden Boss
// genau zeigen zu können, wie ich ihn taktisch spielen will", and "der ganze Taktik-Editor sollte
// super gut nutzbar sein, um ALLES machen zu können"). A page element beside the game: the boss room
// from above (its floor sampled from the client's world), the boss and the raid live, and the plan.
// Saved as server/playbooks/<boss>.json through the dev server; the training module's bots follow it
// (server/mod-wotlk-training: PlanFor).
//
// The plan (version 2):
// - slots: named places the owner makes ("Main tank", "Bait 2", "Melee"), each with who fills it: a
//   role (tank, healer, hunter, melee, ranged), optionally only the n-th of that role, a class, or a
//   player by name. A bot takes the first slot in the list that wants it; the server tells the
//   editor who is where ("slots Name=slot,...").
// - phases: in list order; the first whose trigger holds is played. The triggers are the boss's
//   (the playbook's "triggers", from the server's TriggerHolds).
// - a slot's place in a phase: fixed (a spot in the room), boss (yards and degrees from the way he
//   faces his tank: 0 in front, 180 in his back, 90 his left), spread (the slot's players evenly on a
//   circle round a spot or round the boss), stay (where it stood as the phase began), same (as
//   another slot), same-phase (as this slot in another phase).
//
// The map: north up, west to the left (world x north, y west). Drag a marker to move a place, click
// to set the chosen slot's place, the mouse wheel or the buttons zoom. All text here is browser-only
// English (docs/BROWSER-TEXT.md); the plan's labels and notes are the owner's own.

export interface Who { role?: string; index?: number; class?: string; name?: string }
export interface Slot { id: string; label: string; color: string; who: Who }
export interface Placement {
  mode: "fixed" | "boss" | "spread" | "stay" | "same" | "same-phase" | "pull";
  at?: [number, number];
  distance?: number;
  angle?: number;
  radius?: number;
  center?: "point" | "boss";
  as?: string;
  phase?: string;
  /** A reaction of the slot's own players in this phase; "disengage" leaps out of a charge at them. */
  react?: string;
  reactDistance?: number;
  /** A tank's: with his aggro and him off his spot (the playbook's "middle"), it walks him back onto it first. */
  holdBoss?: boolean;
  /** ...only when he stands more than this many yards off his spot (default 10). */
  holdOff?: number;
  /** Moves only when more than this many yards off its spot; unset: the mode's own (stay 4, fixed 3, near the boss 2). */
  tolerance?: number;
  notes?: string;
}
export interface Phase {
  id: string; label: string; when: string; notes: string; places: Record<string, Placement>;
  /** Only in normal or heroic mode (the run's heroic rules count as heroic); unset: both. */
  difficulty?: "normal" | "heroic" | undefined;
  /** Seconds before the cast for a "-soon" trigger. */
  lead?: number | undefined;
}
export interface Playbook {
  version?: number; boss: string; title: string; middle: [number, number]; entrance?: [number, number];
  sources?: string[]; hazards?: number[]; triggers?: Record<string, string>; slots: Slot[]; phases: Phase[];
  /** mod-playerbots' own movement actions that may still move a bot in a run (default: "avoid aoe"); every other move is the plan's. */
  allow?: string[];
  /** Version 1's roles, read once and turned into slots. */
  roles?: string[];
}

export interface LiveUnit { name: string; x: number; y: number; kind: "boss" | "member" | "self"; color?: string | undefined }

export interface PlaybookHost {
  load(boss: string): Promise<Playbook>;
  save(boss: string, playbook: Playbook): Promise<void>;
  /** The floor height under a point (the client's world), undefined over nothing. */
  groundAt(x: number, y: number): number | undefined;
  /** The boss, the raid and the player now. */
  units(): LiveUnit[];
  /** The boss's middle and the way he faces his tank (radians; undefined without a target), when he is in view. */
  bossFrame(): { x: number; y: number; facing: number | undefined } | undefined;
  /** Who fills which slot, as the server says it (player name -> slot id); returns its unsubscribe. */
  onSlots(listener: (slots: Map<string, string>) => void): () => void;
  /** Asks the server who fills which slot now (`.mgt slots`). */
  requestSlots(): void;
}

const MODES: [Placement["mode"], string][] = [
  ["fixed", "Fixed spot in the room"], ["boss", "Relative to the boss"], ["spread", "Spread on a circle"],
  ["stay", "Stay where it stands"], ["same", "Same as another slot"], ["same-phase", "Same as in another phase"],
  ["pull", "Just outside his aggro range (pull)"],
];
const ROLES = ["", "tank", "healer", "hunter", "melee", "ranged"];
const CLASSES = ["", "warrior", "paladin", "hunter", "rogue", "priest", "deathknight", "shaman", "mage", "warlock", "druid"];
const PALETTE = ["#c79c6e", "#ff4d6d", "#ff7d0a", "#69ccf0", "#40e040", "#abd473", "#f58cba", "#fff569", "#9482c9", "#ffffff"];
const SIZE = 440; // canvas pixels

/** Version 1 (roles) as version 2 (a slot per role). */
function migrate(book: Playbook): Playbook {
  if (book.slots && book.phases.every((phase) => phase.places)) return book;
  const roles = book.roles ?? [];
  book.slots = roles.map((role, i) => ({ id: role, label: role, color: PALETTE[i % PALETTE.length]!, who: { role } }));
  for (const phase of book.phases as (Phase & { roles?: Record<string, Placement> })[]) {
    phase.places = phase.roles ?? {};
    delete phase.roles;
    phase.when ??= phase.id;
  }
  book.version = 2;
  delete book.roles;
  return book;
}

/** Builds the editor for one boss and returns its disposer. */
export function installPlaybookEditor(host: PlaybookHost, boss: string): () => void {
  const style = document.createElement("style");
  style.textContent = `
    #playbook { position: fixed; top: 36px; left: 8px; z-index: 4; width: ${SIZE + 26}px; max-width: calc(100vw - 32px);
      max-height: calc(100vh - 48px); overflow: auto; box-sizing: border-box; font: 12px/1.4 system-ui, sans-serif; color: #ddd;
      background: rgba(8, 8, 12, 0.94); border: 1px solid #665; border-radius: 4px; padding: 8px 12px; }
    #playbook h2 { font-size: 13px; margin: 0; color: #ffd200; flex: 1; }
    #playbook h3 { font-size: 12px; margin: 8px 0 2px; color: #ffd200; font-weight: 600; }
    #playbook .row { display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 0; align-items: center; }
    #playbook button, #playbook select { font: inherit; padding: 2px 7px; cursor: pointer; color: #ddd; background: #222;
      border: 1px solid #555; border-radius: 3px; }
    #playbook button[aria-pressed="true"] { color: #ffd200; border-color: #ffd200; }
    #playbook button.primary { color: #fff; background: #3a2a10; border-color: #ffd200; }
    #playbook button.chip { display: inline-flex; gap: 4px; align-items: center; }
    #playbook .dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
    #playbook textarea { width: 100%; box-sizing: border-box; min-height: 42px; font: inherit; color: #ddd; background: #111;
      border: 1px solid #444; border-radius: 3px; padding: 4px; }
    #playbook input { font: inherit; color: #ddd; background: #111; border: 1px solid #444; border-radius: 3px; padding: 1px 4px; }
    #playbook input[type=number] { width: 58px; }
    #playbook input[type=color] { width: 28px; height: 20px; padding: 0; }
    #playbook canvas { display: block; width: 100%; max-width: ${SIZE}px; aspect-ratio: 1; cursor: crosshair; background: #000; border: 1px solid #333; }
    #playbook .hint { color: #999; font-size: 11px; }
    #playbook .status { color: #9c9; min-height: 1.2em; }
    #playbook .status.dirty { color: #fc6; }
  `;
  document.head.append(style);
  const panel = document.createElement("div");
  panel.id = "playbook";
  document.body.append(panel);
  // Keys typed into the editor are not the game's.
  panel.addEventListener("keydown", (event) => event.stopPropagation());

  let book: Playbook | undefined;
  let phaseId = "";
  let slotId = "";
  let status = "Loading…";
  let dirty = false;
  let range = 50; // yards from the view's centre to each edge
  let center: [number, number] = [0, 0]; // the view's centre: the boss's spot as the plan was loaded
  let floor: ImageData | undefined;
  let floorRange = 0;
  let assigned = new Map<string, string>(); // player name -> slot id
  const undo: string[] = [];
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const line = document.createElement("div");

  const phase = () => book?.phases.find((each) => each.id === phaseId);
  const slot = () => book?.slots.find((each) => each.id === slotId);
  const changed = () => { dirty = true; status = "Changed: not saved yet."; };
  const snapshot = () => { if (book) { undo.push(JSON.stringify(book)); if (undo.length > 100) undo.shift(); } };
  const uniqueId = (base: string, taken: string[]) => { let id = base, n = 2; while (taken.includes(id)) id = `${base}${n++}`; return id; };

  const scale = () => SIZE / (range * 2);
  const toScreen = (x: number, y: number): [number, number] => {
    const [mx, my] = center;
    return [SIZE / 2 - (y - my) * scale(), SIZE / 2 - (x - mx) * scale()];
  };
  const toWorld = (sx: number, sy: number): [number, number] => {
    const [mx, my] = center;
    return [mx + (SIZE / 2 - sy) / scale(), my + (SIZE / 2 - sx) / scale()];
  };
  // The boss's frame: live, else his middle facing the first fixed place of a tank slot.
  const frame = (): { x: number; y: number; facing: number } => {
    const live = host.bossFrame();
    const [x, y] = live ? [live.x, live.y] : book!.middle;
    if (live?.facing !== undefined) return { x, y, facing: live.facing };
    for (const each of book!.phases) {
      for (const s of book!.slots) {
        const place = each.places[s.id];
        if (s.who.role === "tank" && place?.mode === "fixed" && place.at) return { x, y, facing: Math.atan2(place.at[1] - y, place.at[0] - x) };
      }
    }
    return { x, y, facing: 0 };
  };
  const fromBoss = (distance: number, angle: number): [number, number] => {
    const f = frame();
    const a = f.facing + (angle * Math.PI) / 180;
    return [f.x + Math.cos(a) * distance, f.y + Math.sin(a) * distance];
  };
  // A slot's place in a phase through same / same-phase: the placement and the slot it belongs to.
  const resolvePlace = (phaseOf: Phase, id: string): { place: Placement; owner: string } | undefined => {
    let current = phaseOf, slotName = id;
    for (let depth = 0; depth < 8; depth++) {
      const place = current.places[slotName];
      if (!place) return undefined;
      if (place.mode === "same" && place.as) slotName = place.as;
      else if (place.mode === "same-phase" && place.phase) {
        const other = book!.phases.find((each) => each.id === place.phase);
        if (!other) return undefined;
        current = other;
      } else return { place, owner: slotName };
    }
    return undefined;
  };
  // Where a placement's marker is (the spot, or a spread's middle).
  // A slot's place in plain words, for the phase's summary.
  const describe = (place: Placement): string => {
    const label = (id: string | undefined) => book?.slots.find((s) => s.id === id)?.label ?? id ?? "?";
    const side = (angle: number) => {
      const a = ((angle % 360) + 360) % 360;
      if (a < 20 || a > 340) return "in front of him";
      if (a > 160 && a < 200) return "behind him";
      return `${a < 180 ? "left of" : "right of"} him (${Math.round(angle)}°)`;
    };
    let text: string;
    switch (place.mode) {
      case "fixed": text = `stands at ${place.at ? `${place.at[0]}, ${place.at[1]}` : "?"}`; break;
      case "boss": text = `stands ${place.distance ?? 0} yd ${side(place.angle ?? 0)}`; break;
      case "spread": text = `spreads ${place.radius ?? 0} yd round ${place.center === "boss" ? `a point ${place.distance ?? 0} yd ${side(place.angle ?? 0)}` : "a spot"}`; break;
      case "stay": text = "stays where it stands"; break;
      case "pull": text = "stands just outside his aggro range, on the way in from the gate"; break;
      case "same": text = `does as ${label(place.as)}`; break;
      default: text = `does as in ${book?.phases.find((p) => p.id === place.phase)?.label ?? place.phase ?? "?"}`;
    }
    if (place.tolerance) text += `, moves only when more than ${place.tolerance} yd off`;
    if (place.react === "disengage") text += `, leaps out of his charge (Disengage) at ${place.reactDistance ?? 10} yd`;
    if (place.holdBoss) text += `, with his aggro walks him back to his spot once when he is more than ${place.holdOff ?? 10} yd off`;
    return text;
  };
  const markerOf = (place: Placement): [number, number] | undefined => {
    if (place.mode === "fixed") return place.at;
    if (place.mode === "boss") return fromBoss(place.distance ?? 0, place.angle ?? 0);
    if (place.mode === "spread") return place.center === "boss" ? fromBoss(place.distance ?? 0, place.angle ?? 0) : place.at;
    // The server's pull spot: his aggro range against level 80 (23 yd, Creature::GetAggroRange) and
    // half a yard, from his spot towards the gate.
    if (place.mode === "pull" && book?.entrance) {
      const [mx, my] = book.middle, [ex, ey] = book.entrance;
      const length = Math.hypot(ex - mx, ey - my) || 1;
      return [mx + ((ex - mx) / length) * 23.5, my + ((ey - my) / length) * 23.5];
    }
    return undefined;
  };
  const membersOf = (id: string) => [...assigned].filter(([, s]) => s === id).map(([name]) => name);

  /** The floor from the client's world: light where the boss's floor is, dark elsewhere. */
  const sampleFloor = () => {
    if (!book) return;
    const image = new ImageData(SIZE, SIZE);
    const base = host.groundAt(center[0], center[1]);
    const step = 2;
    for (let sy = 0; sy < SIZE; sy += step) {
      for (let sx = 0; sx < SIZE; sx += step) {
        const [x, y] = toWorld(sx + step / 2, sy + step / 2);
        const z = host.groundAt(x, y);
        let shade = 0;
        if (z !== undefined && base !== undefined) {
          const dz = z - base;
          shade = Math.abs(dz) < 1 ? 70 : dz > 0 ? Math.max(25, 55 - dz) : 12;
        }
        for (let py = sy; py < sy + step; py++) {
          for (let px = sx; px < sx + step; px++) {
            const i = (py * SIZE + px) * 4;
            image.data[i] = shade * 0.8; image.data[i + 1] = shade * 0.95; image.data[i + 2] = shade * 1.2; image.data[i + 3] = 255;
          }
        }
      }
    }
    floor = image;
    floorRange = range;
  };

  const draw = () => {
    const g = canvas.getContext("2d");
    if (!g || !book) return;
    if (floorRange !== range) sampleFloor();
    if (floor) g.putImageData(floor, 0, 0); else { g.fillStyle = "#000"; g.fillRect(0, 0, SIZE, SIZE); }
    g.strokeStyle = "rgba(255,255,255,0.06)";
    for (let i = -Math.floor(range / 10) * 10; i <= range; i += 10) {
      const p = SIZE / 2 + i * scale();
      g.beginPath(); g.moveTo(p, 0); g.lineTo(p, SIZE); g.moveTo(0, p); g.lineTo(SIZE, p); g.stroke();
    }
    g.font = "11px system-ui";
    g.fillStyle = "#888"; g.fillText("N", SIZE / 2 - 3, 12); g.fillText(`${range * 2} yd across`, 6, SIZE - 6);
    if (book.entrance) { const [ex, ey] = toScreen(...book.entrance); g.fillText("entrance", ex - 20, ey - 6); }
    const f = frame();
    const [bx, by] = toScreen(f.x, f.y);
    g.strokeStyle = "rgba(255,80,80,0.6)"; g.beginPath(); g.arc(bx, by, 20.25 * scale(), 0, Math.PI * 2); g.stroke();
    const [fx, fy] = toScreen(f.x + Math.cos(f.facing) * 12, f.y + Math.sin(f.facing) * 12);
    g.beginPath(); g.moveTo(bx, by); g.lineTo(fx, fy); g.stroke();
    // His spot: where the tanks hold him (the playbook's "middle"), a diamond to drag.
    {
      const [px, py] = toScreen(book.middle[0], book.middle[1]);
      g.strokeStyle = "#ff5050"; g.fillStyle = "rgba(255,80,80,0.35)"; g.lineWidth = 2;
      g.beginPath(); g.moveTo(px, py - 8); g.lineTo(px + 8, py); g.lineTo(px, py + 8); g.lineTo(px - 8, py); g.closePath(); g.fill(); g.stroke();
      g.lineWidth = 1; g.fillStyle = "#ff9090"; g.fillText("Boss spot", px + 10, py + 14);
    }
    const current = phase();
    if (current) {
      for (const s of book.slots) {
        const resolved = resolvePlace(current, s.id);
        if (!resolved || resolved.owner !== s.id) continue;
        const at = markerOf(resolved.place);
        if (!at) continue;
        const [sx, sy] = toScreen(at[0], at[1]);
        const selected = s.id === slotId;
        g.globalAlpha = selected ? 1 : 0.7;
        if (resolved.place.mode === "spread") {
          const radius = resolved.place.radius ?? 0;
          g.strokeStyle = s.color; g.setLineDash([4, 3]); g.beginPath(); g.arc(sx, sy, radius * scale(), 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
          const n = Math.max(1, membersOf(s.id).length || 3);
          for (let i = 0; i < n; i++) {
            const a = f.facing + (i * 2 * Math.PI) / n;
            const [px, py] = toScreen(at[0] + Math.cos(a) * radius, at[1] + Math.sin(a) * radius);
            g.fillStyle = s.color; g.beginPath(); g.arc(px, py, 3, 0, Math.PI * 2); g.fill();
          }
        }
        g.fillStyle = s.color; g.beginPath(); g.arc(sx, sy, selected ? 7 : 5, 0, Math.PI * 2); g.fill();
        if (selected) { g.strokeStyle = "#fff"; g.lineWidth = 2; g.stroke(); g.lineWidth = 1; }
        // The slots that borrow this place, named with it.
        const borrowers = book.slots.filter((other) => other.id !== s.id && resolvePlace(current, other.id)?.owner === s.id).map((other) => other.label);
        g.fillStyle = "#fff"; g.fillText([s.label, ...borrowers].join(", "), sx + 9, sy + 4);
        g.globalAlpha = 1;
      }
    }
    // The raid and the boss now, in their slot's colour.
    const colorOf = new Map(book.slots.map((s) => [s.id, s.color]));
    for (const unit of host.units()) {
      const [sx, sy] = toScreen(unit.x, unit.y);
      if (sx < 0 || sy < 0 || sx > SIZE || sy > SIZE) continue;
      const slotColor = colorOf.get(assigned.get(unit.name) ?? "");
      g.fillStyle = unit.kind === "boss" ? "#ff3030" : unit.kind === "self" ? "#ffd200" : slotColor ?? unit.color ?? "#ccc";
      g.fillRect(sx - 3, sy - 3, 6, 6);
      if (unit.kind === "member" && unit.name && range <= 35) { g.fillStyle = "rgba(255,255,255,0.6)"; g.fillText(unit.name, sx + 5, sy - 4); }
    }
  };

  // Sets the chosen slot's own place at a world point (a borrowed place becomes its own fixed spot).
  const placeAt = (x: number, y: number) => {
    const current = phase();
    if (!current || !slotId) return;
    const place = current.places[slotId] ?? (current.places[slotId] = { mode: "fixed" });
    const f = frame();
    const relative = () => {
      place.distance = Math.round(Math.hypot(x - f.x, y - f.y) * 10) / 10;
      place.angle = Math.round(((((Math.atan2(y - f.y, x - f.x) - f.facing) * 180) / Math.PI) % 360 + 540) % 360 - 180);
    };
    if (place.mode === "boss") relative();
    else if (place.mode === "spread") { if (place.center === "boss") relative(); else place.at = [Math.round(x * 10) / 10, Math.round(y * 10) / 10]; }
    else { place.mode = "fixed"; place.at = [Math.round(x * 10) / 10, Math.round(y * 10) / 10]; delete place.as; delete place.phase; }
    changed();
  };

  // The map's mouse: press on a marker to choose and drag it, press elsewhere to place the chosen slot.
  let dragging = false;
  let draggingBoss = false;
  // Moves his spot; the tank spots that hold him there (fixed, "walks him back") move with it.
  const moveBossSpot = (x: number, y: number) => {
    if (!book) return;
    const [ox, oy] = book.middle;
    const nx = Math.round(x * 10) / 10, ny = Math.round(y * 10) / 10;
    for (const each of book.phases)
      for (const place of Object.values(each.places))
        if (place.holdBoss && place.mode === "fixed" && place.at)
          place.at = [Math.round((place.at[0] + nx - ox) * 10) / 10, Math.round((place.at[1] + ny - oy) * 10) / 10];
    book.middle = [nx, ny];
    changed();
  };
  const screenOf = (event: MouseEvent): [number, number] => {
    const rect = canvas.getBoundingClientRect();
    return [((event.clientX - rect.left) / rect.width) * SIZE, ((event.clientY - rect.top) / rect.height) * SIZE];
  };
  canvas.addEventListener("mousedown", (event) => {
    if (!book) return;
    const [sx, sy] = screenOf(event);
    const [bx, by] = toScreen(book.middle[0], book.middle[1]);
    if (Math.hypot(bx - sx, by - sy) <= 10) { snapshot(); draggingBoss = true; return; }
    const current = phase();
    if (current) {
      for (const s of book.slots) {
        const resolved = resolvePlace(current, s.id);
        const at = resolved && resolved.owner === s.id ? markerOf(resolved.place) : undefined;
        if (!at) continue;
        const [mx, my] = toScreen(at[0], at[1]);
        if (Math.hypot(mx - sx, my - sy) <= 9) { slotId = s.id; break; }
      }
    }
    snapshot();
    dragging = true;
    placeAt(...toWorld(sx, sy));
    render();
  });
  canvas.addEventListener("mousemove", (event) => {
    if (draggingBoss) { moveBossSpot(...toWorld(...screenOf(event))); draw(); }
    else if (dragging) { placeAt(...toWorld(...screenOf(event))); draw(); }
  });
  const mouseUp = () => { if (dragging || draggingBoss) { dragging = false; draggingBoss = false; render(); } };
  window.addEventListener("mouseup", mouseUp);
  canvas.addEventListener("wheel", (event) => { event.preventDefault(); range = Math.min(90, Math.max(15, range + (event.deltaY > 0 ? 5 : -5))); draw(); }, { passive: false });

  const button = (label: string, onClick: () => void, pressed?: boolean, primary = false): HTMLButtonElement => {
    const b = document.createElement("button");
    b.textContent = label;
    if (pressed !== undefined) b.setAttribute("aria-pressed", String(pressed));
    if (primary) b.className = "primary";
    b.addEventListener("click", onClick);
    return b;
  };
  const row = (...children: (HTMLElement | string)[]) => { const r = document.createElement("div"); r.className = "row"; r.append(...children); return r; };
  const heading = (text: string) => { const h = document.createElement("h3"); h.textContent = text; return h; };
  const select = (options: [string, string][], value: string, onChange: (value: string) => void) => {
    const s = document.createElement("select");
    for (const [v, label] of options) { const o = document.createElement("option"); o.value = v; o.textContent = label; o.selected = v === value; s.append(o); }
    s.addEventListener("change", () => { snapshot(); onChange(s.value); changed(); render(); });
    return s;
  };
  const input = (type: string, value: string, onChange: (value: string) => void, width?: string) => {
    const i = document.createElement("input");
    i.type = type; i.value = value;
    if (width) i.style.width = width;
    i.addEventListener("change", () => { snapshot(); onChange(i.value); changed(); render(); });
    return i;
  };
  const textarea = (value: string, onInput: (text: string) => void) => {
    const t = document.createElement("textarea");
    t.value = value;
    t.addEventListener("focus", () => snapshot(), { once: true });
    t.addEventListener("input", () => { onInput(t.value); changed(); line.className = "status dirty"; line.textContent = status; });
    return t;
  };
  const checkbox = (value: boolean, onChange: (on: boolean) => void) => {
    const c = document.createElement("input");
    c.type = "checkbox"; c.checked = value;
    c.addEventListener("change", () => { snapshot(); onChange(c.checked); changed(); render(); });
    return c;
  };
  const labeled = (label: string, element: HTMLElement) => { const span = document.createElement("span"); span.append(`${label} `, element); return span; };
  const move = <T>(list: T[], index: number, by: number) => {
    const to = index + by;
    if (to < 0 || to >= list.length) return;
    snapshot();
    [list[index], list[to]] = [list[to]!, list[index]!];
    changed();
    render();
  };

  const render = () => {
    panel.replaceChildren();
    const title = document.createElement("h2");
    title.textContent = `Tactics: ${book?.title ?? boss}`;
    line.className = dirty ? "status dirty" : "status";
    line.textContent = status;
    panel.append(row(title,
      button("Save", () => { if (!book) return; host.save(boss, book).then(() => { dirty = false; status = `Saved to server/playbooks/${boss}.json; the bots follow it now.`; render(); }, (error: unknown) => { status = `Not saved: ${String(error)}`; render(); }); }, undefined, true),
      button("Undo", () => { const last = undo.pop(); if (last) { book = JSON.parse(last) as Playbook; changed(); render(); } }),
      button("Close", () => dispose())), line);
    if (!book) return;
    const triggers = book.triggers ?? { normal: "Always" };

    // Phases.
    panel.append(row(labeled("Bots move only by this plan, and by themselves only for", input("text", (book.allow ?? ["avoid aoe"]).join(", "), (v) => {
      book!.allow = v.split(",").map((name) => name.trim()).filter((name) => name);
    }, "160px")), "(mod-playerbots action names; \"avoid aoe\": stepping out of ground effects)"));
    panel.append(heading("Phases (the first whose trigger holds is played)"));
    panel.append(row(...book.phases.map((each) => button(`${each.label} (${each.when}${each.difficulty ? `, ${each.difficulty}` : ""})`, () => { phaseId = each.id; render(); }, each.id === phaseId)),
      button("+ phase", () => {
        snapshot();
        const id = uniqueId("phase", book!.phases.map((p) => p.id));
        const fallback = book!.phases.at(-1)?.id ?? id;
        book!.phases.unshift({ id, label: "New phase", when: Object.keys(triggers)[0] ?? "normal", notes: "", places: Object.fromEntries(book!.slots.map((s) => [s.id, { mode: "same-phase", phase: fallback } as Placement])) });
        phaseId = id; changed(); render();
      })));
    const current = phase();
    if (current) {
      const index = book.phases.indexOf(current);
      panel.append(row(labeled("name", input("text", current.label, (v) => { current.label = v; }, "120px")),
        labeled("when", select(Object.entries(triggers).map(([k, d]) => [k, `${k}: ${d}`]), current.when, (v) => { current.when = v; })),
        ...(current.when.endsWith("-soon") || current.when === "pull" ? [labeled(current.when === "pull" ? "seconds" : "seconds before", input("number", String(current.lead ?? 5), (v) => { current.lead = Math.max(0, Number(v)); }, "50px"))] : []),
        labeled("mode", select([["", "normal and heroic"], ["normal", "normal only"], ["heroic", "heroic only"]], current.difficulty ?? "", (v) => { if (v) current.difficulty = v as "normal" | "heroic"; else delete current.difficulty; })),
        button("↑", () => move(book!.phases, index, -1)), button("↓", () => move(book!.phases, index, 1)),
        button("Duplicate", () => { snapshot(); const copy = JSON.parse(JSON.stringify(current)) as Phase; copy.id = uniqueId(current.id, book!.phases.map((p) => p.id)); copy.label = `${current.label} copy`; book!.phases.splice(index, 0, copy); phaseId = copy.id; changed(); render(); }),
        button("Delete", () => { if (book!.phases.length <= 1) return; snapshot(); book!.phases.splice(index, 1); phaseId = book!.phases[0]!.id; changed(); render(); })));
      panel.append(row(`${current.label}: what the raid should do`), textarea(current.notes, (text) => { current.notes = text; }));
      const words = document.createElement("div"); words.className = "hint";
      words.append(`In words, when ${triggers[current.when] ?? current.when}${current.when.endsWith("-soon") ? ` (${current.lead ?? 5} s before)` : current.when === "pull" ? ` (${current.lead ?? 5} s)` : ""}${current.difficulty ? `, ${current.difficulty} only` : ""}:`);
      for (const s of book.slots) {
        const line = document.createElement("div");
        line.textContent = `• ${s.label}: ${describe(current.places[s.id] ?? { mode: "stay" })}`;
        words.append(line);
      }
      panel.append(words);
    }

    // Slots.
    panel.append(heading("Slots (a player takes the first slot that wants him)"));
    panel.append(row(...book.slots.map((s) => {
      const b = button("", () => { slotId = s.id; render(); }, s.id === slotId);
      const dot = document.createElement("span"); dot.className = "dot"; dot.style.background = s.color;
      b.className = "chip"; b.append(dot, `${s.label}${membersOf(s.id).length ? ` (${membersOf(s.id).length})` : ""}`);
      return b;
    }), button("+ slot", () => {
      snapshot();
      const id = uniqueId("slot", book!.slots.map((s) => s.id));
      book!.slots.unshift({ id, label: "New slot", color: PALETTE[book!.slots.length % PALETTE.length]!, who: { role: "ranged", index: 1 } });
      for (const p of book!.phases) p.places[id] = { mode: "stay" };
      slotId = id; changed(); render();
    })));
    const chosen = slot();
    if (chosen) {
      const index = book.slots.indexOf(chosen);
      panel.append(row(labeled("name", input("text", chosen.label, (v) => { chosen.label = v; }, "110px")),
        input("color", chosen.color, (v) => { chosen.color = v; }),
        button("↑", () => move(book!.slots, index, -1)), button("↓", () => move(book!.slots, index, 1)),
        button("Delete", () => { snapshot(); book!.slots.splice(index, 1); for (const p of book!.phases) delete p.places[chosen.id]; slotId = book!.slots[0]?.id ?? ""; changed(); render(); })));
      panel.append(row("who:",
        select(ROLES.map((r) => [r, r || "any role"]), chosen.who.role ?? "", (v) => { if (v) chosen.who.role = v; else delete chosen.who.role; }),
        labeled("only the n-th (0: all)", input("number", String(chosen.who.index ?? 0), (v) => { const n = Math.max(0, Math.round(Number(v))); if (n) chosen.who.index = n; else delete chosen.who.index; })),
        select(CLASSES.map((c) => [c, c || "any class"]), chosen.who.class ?? "", (v) => { if (v) chosen.who.class = v; else delete chosen.who.class; }),
        labeled("player", input("text", chosen.who.name ?? "", (v) => { if (v.trim()) chosen.who.name = v.trim(); else delete chosen.who.name; }, "90px"))));
      const members = membersOf(chosen.id);
      const now = document.createElement("div"); now.className = "hint";
      now.textContent = members.length ? `Now in this slot: ${members.join(", ")}` : "Nobody in this slot now (the server tells when a raid is built or a plan is saved).";
      panel.append(now);
    }

    // The map.
    panel.append(row(button("−", () => { range = Math.min(90, range + 10); draw(); }), button("+", () => { range = Math.max(15, range - 10); draw(); }),
      button("Reload map", () => { floorRange = 0; draw(); }),
      button("Use my position", () => { const self = host.units().find((unit) => unit.kind === "self"); if (self) { snapshot(); placeAt(self.x, self.y); render(); } })));
    panel.append(canvas);
    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = "Drag a marker to move it, click to place the chosen slot, wheel to zoom. Red diamond: his spot, where the tanks hold him; the tank spots that hold him there move with it. Red ring: the boss's reach, the line points at his tank. Squares: the raid now in their slot's colour (yellow: you).";
    panel.append(hint);
    const spot = book.middle;
    panel.append(row("Boss spot (where the tanks hold him):",
      labeled("x", input("number", String(spot[0]), (v) => moveBossSpot(Number(v), spot[1]), "70px")),
      labeled("y", input("number", String(spot[1]), (v) => moveBossSpot(spot[0], Number(v)), "70px")),
      button("Here: his position now", () => { const live = host.units().find((unit) => unit.kind === "boss"); if (live) { snapshot(); moveBossSpot(live.x, live.y); render(); } })));

    // The chosen slot's place in this phase.
    if (current && chosen) {
      const place = current.places[chosen.id] ?? (current.places[chosen.id] = { mode: "stay" });
      panel.append(heading(`${chosen.label} in ${current.label}`));
      const extras: HTMLElement[] = [];
      if (place.mode === "same") extras.push(select(book.slots.filter((s) => s.id !== chosen.id).map((s) => [s.id, s.label]), place.as ?? "", (v) => { place.as = v; }));
      if (place.mode === "same-phase") extras.push(select(book.phases.filter((p) => p.id !== current.id).map((p) => [p.id, p.label]), place.phase ?? "", (v) => { place.phase = v; }));
      if (place.mode === "spread") {
        extras.push(select([["point", "round a spot"], ["boss", "round a point by the boss"]], place.center ?? "point", (v) => { place.center = v as "point" | "boss"; }));
        extras.push(labeled("radius", input("number", String(place.radius ?? 5), (v) => { place.radius = Number(v); })));
      }
      if (place.mode === "boss" || (place.mode === "spread" && place.center === "boss")) {
        extras.push(labeled("yards", input("number", String(place.distance ?? 0), (v) => { place.distance = Number(v); })));
        extras.push(labeled("degrees (0 front, 180 back, 90 left)", input("number", String(place.angle ?? 0), (v) => { place.angle = Number(v); })));
      }
      if (place.mode === "fixed" || (place.mode === "spread" && place.center !== "boss")) {
        const at = place.at ?? book.middle;
        extras.push(labeled("x", input("number", String(at[0]), (v) => { place.at = [Number(v), at[1]]; })), labeled("y", input("number", String(at[1]), (v) => { place.at = [at[0], Number(v)]; })));
      }
      panel.append(row(select(MODES, place.mode, (v) => {
        const marker = markerOf(place) ?? book!.middle;
        place.mode = v as Placement["mode"];
        if (place.mode === "same") place.as ??= book!.slots.find((s) => s.id !== chosen.id)?.id ?? "";
        if (place.mode === "same-phase") place.phase ??= book!.phases.find((p) => p.id !== current.id)?.id ?? "";
        if (place.mode === "spread") { place.radius ??= 5; place.center ??= "point"; place.at ??= marker; }
        if (place.mode === "fixed") place.at ??= marker;
      }), ...extras));
      panel.append(row(labeled("reaction", select([["", "none"], ["disengage", "Disengage out of his charge"]], place.react ?? "", (v) => { if (v) { place.react = v; place.reactDistance ??= 10; } else { delete place.react; delete place.reactDistance; } })),
        ...(place.react ? [labeled("when he is this many yards away", input("number", String(place.reactDistance ?? 10), (v) => { place.reactDistance = Math.max(1, Number(v)); }, "50px"))] : []),
        labeled("moves only when more than", input("number", place.tolerance ? String(place.tolerance) : "", (v) => { const n = Number(v); if (v.trim() && n > 0) place.tolerance = n; else delete place.tolerance; }, "45px")), "yd off its spot (empty: the mode's own)"));
      panel.append(row(labeled("with his aggro, walks him back to his spot once", checkbox(place.holdBoss ?? false, (on) => { if (on) place.holdBoss = true; else { delete place.holdBoss; delete place.holdOff; } })),
        ...(place.holdBoss ? [labeled("when he stands more than", input("number", String(place.holdOff ?? 10), (v) => { place.holdOff = Math.max(3, Number(v)); }, "45px")), "yd off his spot"] : [])));
      panel.append(row(`What ${chosen.label} should do here:`), textarea(place.notes ?? "", (text) => { place.notes = text; }));
    }
    draw();
  };

  const offSlots = host.onSlots((slots) => { assigned = slots; if (book && !dragging) render(); });
  host.requestSlots();
  host.load(boss).then((loaded) => {
    book = migrate(loaded);
    center = [...book.middle];
    phaseId = book.phases[0]?.id ?? "";
    slotId = book.slots[0]?.id ?? "";
    status = "";
    render();
  }, (error: unknown) => { status = `Could not load: ${String(error)}`; render(); });
  render();
  const timer = setInterval(() => { if (book && !dragging) draw(); }, 250);
  const dispose = () => { clearInterval(timer); offSlots(); window.removeEventListener("mouseup", mouseUp); panel.remove(); style.remove(); };
  return dispose;
}
