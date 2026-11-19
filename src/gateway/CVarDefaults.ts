// The engine's console variables and their default values, read from the installed Wow.exe (3.3.5a,
// 12340). Config.wtf stores only what differs from these defaults, so without them `GetCVar` would
// answer nil for most of the options the interface shows.
//
// Wow.exe registers each CVar with one function whose arguments are pushed right to left:
//   push <default string> ; push <flags> ; push <help string> ; push <name string> ; … call Register
// Reading backwards from every `push <name>` in .text gives the three arguments before it. Help and
// flags may also come from a register (`push ebx` holding 0), and the compiler may put a
// `mov [address], eax` (the previous registration's result) between the pushes.
//
// Two checks keep other uses of a name (lookups, console commands) out: the default must be a pushed
// literal string, and a call to the registration function must follow within a few instructions. That
// function is found as the call target that follows the unambiguous matches (both strings and an
// immediate flags value).
//
// A default may also be pushed from a register. Two forms are read:
//   - loaded from a global just before: `mov ecx, [0x00AD1C2C]` (a `char*` to "4"), then only pushes
//     and stores up to `push ecx` (cameraSmoothStyle, cameraView, ...);
//   - chosen by locale: `mov esi, "1"; call LocaleIndex; sub eax, 2; jz alt; ...; jnz skip; alt: mov esi, "0"`
//     (timeMgrUseMilitaryTime: 12-hour clock for the US, Korean and Latin American locales, 24-hour otherwise). LocaleIndex
//     loops over the client's own table of locale codes (`mov eax, [esi*4 + table]`, `cmp esi, n`),
//     which gives each locale its index.
// CVars whose default is computed (gxWindow, gxMaximize, gxFixLag, Sound_EnableDSPEffects: a stack
// buffer or a computed value) cannot be read this way and get none.

const PUSH_IMM32 = 0x68;
const PUSH_IMM8 = 0x6a;
const MOV_MEMORY_EAX = 0xa3;
const CALL_REL32 = 0xe8;
/** `push eax` … `push edi`. */
const isPushRegister = (byte: number) => byte >= 0x50 && byte <= 0x57;
/** How far after `push <name>` the call may come (interleaved stores and pushes of later arguments). */
const CALL_WINDOW = 24;

interface Section { name: string; virtualAddress: number; virtualSize: number; rawOffset: number; rawSize: number }

export class PeImage {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  readonly imageBase: number;
  readonly sections: readonly Section[];

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (this.#view.getUint16(0, true) !== 0x5a4d) throw new Error("Not a Windows executable (no MZ header)");
    const pe = this.#view.getUint32(0x3c, true);
    if (this.#view.getUint32(pe, true) !== 0x4550) throw new Error("Not a PE image");
    if (this.#view.getUint16(pe + 24, true) !== 0x10b) throw new Error("Not a 32-bit PE image");
    const count = this.#view.getUint16(pe + 6, true);
    const optionalSize = this.#view.getUint16(pe + 20, true);
    this.imageBase = this.#view.getUint32(pe + 24 + 28, true);
    const sections: Section[] = [];
    for (let index = 0; index < count; index++) {
      const at = pe + 24 + optionalSize + index * 40;
      const rawName = bytes.subarray(at, at + 8);
      const end = rawName.indexOf(0);
      sections.push({
        name: new TextDecoder("latin1").decode(end < 0 ? rawName : rawName.subarray(0, end)),
        virtualSize: this.#view.getUint32(at + 8, true),
        virtualAddress: this.#view.getUint32(at + 12, true),
        rawSize: this.#view.getUint32(at + 16, true),
        rawOffset: this.#view.getUint32(at + 20, true),
      });
    }
    this.sections = sections;
  }

  section(name: string): Section | undefined {
    return this.sections.find((section) => section.name === name);
  }

  /** The file offset of a virtual address, if a section maps it from the file. */
  offsetOf(address: number): number | undefined {
    const rva = address - this.imageBase;
    const section = this.sections.find((s) => rva >= s.virtualAddress && rva < s.virtualAddress + s.rawSize);
    return section ? section.rawOffset + (rva - section.virtualAddress) : undefined;
  }

  /** A NUL-terminated string at a virtual address, if it is printable ASCII. */
  stringAt(address: number, maxLength = 512): string | undefined {
    const offset = this.offsetOf(address);
    if (offset === undefined) return undefined;
    let end = offset;
    while (end < this.#bytes.length && end - offset < maxLength && this.#bytes[end] !== 0) {
      const byte = this.#bytes[end]!;
      if (byte < 0x20 || byte > 0x7e) return undefined;
      end++;
    }
    if (this.#bytes[end] !== 0) return undefined;
    return new TextDecoder("latin1").decode(this.#bytes.subarray(offset, end));
  }

  /** The virtual address of a file offset inside a section. */
  addressOf(offset: number): number {
    const section = this.sections.find((s) => offset >= s.rawOffset && offset < s.rawOffset + s.rawSize);
    if (!section) throw new RangeError(`File offset ${offset} is outside every section`);
    return this.imageBase + section.virtualAddress + (offset - section.rawOffset);
  }

  u8(offset: number): number {
    return this.#bytes[offset]!;
  }

  u32(offset: number): number {
    return this.#view.getUint32(offset, true);
  }
}

export interface CVarDefault {
  readonly name: string;
  readonly defaultValue: string;
  /** Empty when the help text is pushed from a register (none). */
  readonly help: string;
  /** NaN when the flags are pushed from a register. */
  readonly flags: number;
  /** A default the engine chooses by the client's locale (locale code -> value), when it does. */
  readonly localeDefaults?: Readonly<Record<string, string>>;
}

interface Candidate extends CVarDefault {
  /** Both strings and the flags were immediates. */
  readonly unambiguous: boolean;
  /** Call targets within the window after `push <name>`. */
  readonly calls: readonly number[];
}

const CVAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{1,63}$/;

/** One pushed argument read backwards from `end` (the byte after it): its start and what it holds. */
type Argument = { at: number; kind: "string"; value: string } | { at: number; kind: "number"; value: number } | { at: number; kind: "register" };

function argumentBefore(image: PeImage, end: number): Argument | undefined {
  // A `mov [address], eax` between two pushes belongs to the code around the call; step over it.
  if (image.u8(end - 5) === MOV_MEMORY_EAX && (image.u8(end - 10) === PUSH_IMM32 || image.u8(end - 7) === PUSH_IMM8 || isPushRegister(image.u8(end - 6)))) {
    end -= 5;
  }
  if (image.u8(end - 5) === PUSH_IMM32) {
    const value = image.stringAt(image.u32(end - 4));
    return value === undefined ? { at: end - 5, kind: "number", value: image.u32(end - 4) } : { at: end - 5, kind: "string", value };
  }
  if (image.u8(end - 2) === PUSH_IMM8) return { at: end - 2, kind: "number", value: image.u8(end - 1) };
  if (isPushRegister(image.u8(end - 1))) return { at: end - 1, kind: "register" };
  return undefined;
}

/** Every CVar registration in the image, by name (lower case, as CVars are looked up). */
export function readCVarDefaults(bytes: Uint8Array): Map<string, CVarDefault> {
  const image = new PeImage(bytes);
  const text = image.section(".text");
  if (!text) throw new Error("The executable has no .text section");
  const candidates: Candidate[] = [];
  const end = text.rawOffset + text.rawSize - 5 - CALL_WINDOW;
  for (let at = text.rawOffset + 32; at < end; at++) {
    if (image.u8(at) !== PUSH_IMM32) continue;
    const name = image.stringAt(image.u32(at + 1), 64);
    if (!name || !CVAR_NAME.test(name)) continue;
    const help = argumentBefore(image, at);
    if (!help || (help.kind === "number" && help.value !== 0)) continue;
    const flags = argumentBefore(image, help.at);
    if (!flags || flags.kind === "string") continue;
    const value = argumentBefore(image, flags.at);
    if (!value || value.kind === "number") continue;
    const resolved = value.kind === "string" ? { value: value.value } : registerDefault(image, value.at);
    if (!resolved) continue;
    const calls: number[] = [];
    for (let offset = at + 5; offset < at + 5 + CALL_WINDOW; offset++) {
      if (image.u8(offset) === CALL_REL32) calls.push((image.addressOf(offset) + 5 + image.u32(offset + 1)) >>> 0);
    }
    candidates.push({
      name, defaultValue: resolved.value,
      ...(resolved.localeDefaults ? { localeDefaults: resolved.localeDefaults } : {}),
      help: help.kind === "string" ? help.value : "",
      flags: flags.kind === "number" ? flags.value : Number.NaN,
      unambiguous: help.kind === "string" && flags.kind === "number",
      calls,
    });
  }

  // The registration function: what the unambiguous matches call first.
  const targets = new Map<number, number>();
  for (const candidate of candidates) {
    if (candidate.unambiguous && candidate.calls[0] !== undefined) targets.set(candidate.calls[0], (targets.get(candidate.calls[0]) ?? 0) + 1);
  }
  const register = [...targets].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (register === undefined) throw new Error("No CVar registrations found in the executable");

  const found = new Map<string, CVarDefault>();
  for (const { unambiguous: _, calls, ...cvar } of candidates) {
    const key = cvar.name.toLowerCase();
    if (calls.includes(register) && !found.has(key)) found.set(key, cvar);
  }
  return found;
}

/** Name → default value for a locale, as `/v1/<locale>/cvar-defaults` serves it. */
export function cvarDefaultValues(bytes: Uint8Array, locale: string): Map<string, string> {
  return new Map([...readCVarDefaults(bytes).values()].map((cvar) => [cvar.name, cvar.localeDefaults?.[locale] ?? cvar.defaultValue]));
}

// ---------------------------------------------------------------- defaults pushed from a register

const MOV_REG_MEMORY = 0x8b;
const MOV_EAX_MEMORY = 0xa1;
const MOV_ESI_IMM32 = 0xbe;
const JZ_SHORT = 0x74;
const JNZ_SHORT = 0x75;
const ESI = 6;

/** `mov reg, [disp32]` (modrm 00 rrr 101) loading `register`. */
const loadsRegister = (image: PeImage, at: number, register: number) =>
  image.u8(at) === MOV_REG_MEMORY && image.u8(at + 1) === (0x05 | (register << 3));

/** Length of an instruction at `at` that only pushes, stores or loads (what may sit between a load and its push), or 0. */
function passiveLength(image: PeImage, at: number): number {
  const op = image.u8(at);
  if (op === PUSH_IMM32 || op === MOV_MEMORY_EAX) return 5;
  if (op === PUSH_IMM8) return 2;
  if (isPushRegister(op)) return 1;
  if (op === MOV_REG_MEMORY && (image.u8(at + 1) & 0xc7) === 0x05) return 6;
  // add esp, imm8: the previous call's arguments popped.
  if (op === 0x83 && image.u8(at + 1) === 0xc4) return 3;
  return 0;
}

/** Whether only passive instructions lie from `from` to exactly `to`, none of them loading `register`. */
function onlyPassive(image: PeImage, from: number, to: number, register: number): boolean {
  let at = from;
  while (at < to) {
    const length = passiveLength(image, at);
    if (!length || loadsRegister(image, at, register)) return false;
    at += length;
  }
  return at === to;
}

/** The default a `push reg` at `pushAt` pushes, when the register was loaded in one of the two readable ways. */
function registerDefault(image: PeImage, pushAt: number): { value: string; localeDefaults?: Record<string, string> } | undefined {
  const register = image.u8(pushAt) - 0x50;
  // Loaded from a global: the nearest `mov reg, [disp32]` before it, with only passive code in between.
  for (let at = pushAt - 5; at >= pushAt - 48; at--) {
    const length = loadsRegister(image, at, register) ? 6 : register === 0 && image.u8(at) === MOV_EAX_MEMORY ? 5 : 0;
    if (!length || !onlyPassive(image, at + length, pushAt, register)) continue;
    const global = image.offsetOf(image.u32(at + length - 4));
    if (global === undefined) return undefined;
    const value = image.stringAt(image.u32(global), 64);
    return value === undefined ? undefined : { value };
  }
  return register === ESI ? localeDefault(image, pushAt) : undefined;
}

/** `mov esi, d; call LocaleIndex; add esp, n; (sub eax, k; jz alt)*; sub eax, k; jnz skip; alt: mov esi, a; …; push esi`. */
function localeDefault(image: PeImage, pushAt: number): { value: string; localeDefaults: Record<string, string> } | undefined {
  for (let at = pushAt - 10; at >= pushAt - 96; at--) {
    if (image.u8(at) !== MOV_ESI_IMM32 || image.u8(at + 5) !== CALL_REL32) continue;
    if (image.u8(at + 10) !== 0x83 || image.u8(at + 11) !== 0xc4) continue; // add esp, imm8
    const fallback = image.stringAt(image.u32(at + 1), 64);
    const codes = localeCodes(image, (image.addressOf(at + 5) + 5 + image.u32(at + 6)) >>> 0);
    if (fallback === undefined || !codes) return undefined;
    // Each `sub eax, k` moves the index on by k; a `jz` must land on the alternative, and the closing
    // `jnz` jumps over it, so equality there falls into it.
    let index = 0;
    let next = at + 13;
    const jumps: { index: number; target: number }[] = [];
    let alternative: number | undefined;
    while (image.u8(next) === 0x83 && image.u8(next + 1) === 0xe8) {
      index += image.u8(next + 2);
      const target = next + 5 + ((image.u8(next + 4) << 24) >> 24);
      if (image.u8(next + 3) === JZ_SHORT) jumps.push({ index, target });
      else if (image.u8(next + 3) === JNZ_SHORT && image.u8(next + 5) === MOV_ESI_IMM32 && target === next + 10) {
        alternative = next + 5;
        jumps.push({ index, target: alternative });
        break;
      } else return undefined;
      next += 5;
    }
    if (alternative === undefined || jumps.some((jump) => jump.target !== alternative)) return undefined;
    const other = image.stringAt(image.u32(alternative + 1), 64);
    if (other === undefined || !onlyPassive(image, alternative + 5, pushAt, ESI)) return undefined;
    const taken = new Set(jumps.map((jump) => jump.index));
    const localeDefaults: Record<string, string> = {};
    codes.forEach((code, position) => { localeDefaults[code] = taken.has(position) ? other : fallback; });
    return { value: fallback, localeDefaults };
  }
  return undefined;
}

/** The locale codes a LocaleIndex function compares against: `mov eax, [esi*4 + table]` … `cmp esi, n`. */
function localeCodes(image: PeImage, address: number): string[] | undefined {
  const start = image.offsetOf(address);
  if (start === undefined) return undefined;
  let table: number | undefined;
  let count: number | undefined;
  for (let at = start; at < start + 48; at++) {
    if (image.u8(at) === 0x8b && image.u8(at + 1) === 0x04 && image.u8(at + 2) === 0xb5) table ??= image.u32(at + 3);
    if (image.u8(at) === 0x83 && image.u8(at + 1) === 0xfe) count ??= image.u8(at + 2);
  }
  const offset = table === undefined ? undefined : image.offsetOf(table);
  if (offset === undefined || count === undefined || count > 32) return undefined;
  const codes: string[] = [];
  for (let index = 0; index < count; index++) {
    const code = image.stringAt(image.u32(offset + index * 4), 8);
    if (code === undefined || !/^[a-z]{2}[A-Z]{2}$/.test(code)) return undefined;
    codes.push(code);
  }
  return codes;
}

