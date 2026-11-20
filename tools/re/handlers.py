"""List the client's packet handlers: opcode -> handler address, from the registrations in Wow.exe
(`push 0; push handler; push opcode; call 0x6b0b80`), with the opcode names from
src/generated/protocol.ts.

Usage: python -I tools/re/handlers.py [name or hex opcode substring]
"""
import re
import struct
import sys
from pathlib import Path

import pefile

pe = pefile.PE(r"F:\Wow\wow_second\Wow.exe", fast_load=True)
base = pe.OPTIONAL_HEADER.ImageBase
image = pe.get_memory_mapped_image()
REGISTER = 0x6B0B80

names = {}
protocol = Path(__file__).resolve().parents[2] / "src" / "generated" / "protocol.ts"
for match in re.finditer(r"^\s+([A-Z][A-Z0-9_]+): 0x([0-9A-F]+),", protocol.read_text(encoding="utf8"), re.M):
    names.setdefault(int(match.group(2), 16), []).append(match.group(1))

found = {}
# push 0 (6a 00); push imm32 handler (68); push opcode (6a imm8 or 68 imm32); call rel32 (e8)
# push 0 (6a 00) or push reg (50-57); push imm32 handler (68); push opcode (6a imm8 or 68 imm32); call rel32
for m in re.finditer(rb"(?:\x6a\x00|[\x50-\x57])\x68(.{4})(?:\x6a(.)|\x68(.{4}))\xe8(.{4})", image, re.S):
    handler = struct.unpack("<I", m.group(1))[0]
    opcode = m.group(2)[0] if m.group(2) is not None else struct.unpack("<I", m.group(3))[0]
    call_at = base + m.end() - 5
    target = call_at + 5 + struct.unpack("<i", m.group(4))[0]
    if target != REGISTER or not (0x401000 <= handler < 0xA00000) or opcode > 0x600:
        continue
    found[opcode] = handler

needle = sys.argv[1].upper() if len(sys.argv) > 1 else ""
for opcode in sorted(found):
    label = "/".join(n for n in names.get(opcode, []) if n.startswith(("SMSG", "MSG", "UMSG"))) or "?"
    line = f"0x{opcode:03x}  {label:40}  0x{found[opcode]:x}"
    if needle in line.upper():
        print(line)
