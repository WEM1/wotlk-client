"""Find the code that refers to a string of Wow.exe (an exact, NUL-terminated match).

Usage: python -I tools/re/strref.py <text> [<text> ...]
Prints each string's address and every instruction operand in .text that names it.
"""
import struct
import sys

import pefile

pe = pefile.PE(r"F:\Wow\wow_second\Wow.exe", fast_load=True)
base = pe.OPTIONAL_HEADER.ImageBase
image = bytes(pe.get_memory_mapped_image())
text = next(s for s in pe.sections if s.Name.startswith(b".text"))
lo, hi = text.VirtualAddress, text.VirtualAddress + text.Misc_VirtualSize

for wanted in sys.argv[1:]:
    needle = b"\0" + wanted.encode() + b"\0"
    at = image.find(needle)
    if at < 0:
        print(f"{wanted}: no such string")
        continue
    while at >= 0:
        va = base + at + 1
        ref = struct.pack("<I", va)
        refs = []
        r = image.find(ref, lo, hi)
        while r >= 0:
            refs.append(f"{base + r - 1:#x}")
            r = image.find(ref, r + 1, hi)
        print(f"{wanted} @ {va:#x}: {' '.join(refs) or 'no code reference'}")
        at = image.find(needle, at + 1)
