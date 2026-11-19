// Opcode names for logs (the generated table, inverted).

import { OPCODES } from "../generated/protocol.ts";

const NAMES = new Map<number, string>(Object.entries(OPCODES).map(([name, code]) => [code as number, name]));

/** The opcode's name, or its number in hex when the table has none. */
export function opcodeName(opcode: number): string {
  return NAMES.get(opcode) ?? `0x${opcode.toString(16)}`;
}
