"""Find the C function behind a Lua global or a script method of Wow.exe (3.3.5a 12340).

The client registers its Lua API from tables of {const char* name, lua_CFunction fn} pairs; this
finds the name's string in the image, then every pair that points at it.

Usage: python -I tools/re/luafn.py <Name> [<Name> ...]
"""
import struct
import sys

import pefile

pe = pefile.PE(r"F:\Wow\wow_second\Wow.exe", fast_load=True)
base = pe.OPTIONAL_HEADER.ImageBase
image = bytes(pe.get_memory_mapped_image())
text = next(s for s in pe.sections if s.Name.startswith(b".text"))
code_lo = base + text.VirtualAddress
code_hi = code_lo + text.Misc_VirtualSize

for name in sys.argv[1:]:
    needle = name.encode() + b"\0"
    found = False
    at = image.find(needle)
    while at >= 0:
        if at == 0 or image[at - 1] == 0:
            string_va = base + at
            ref = struct.pack("<I", string_va)
            r = image.find(ref)
            while r >= 0:
                if r % 4 == 0 and r + 8 <= len(image):
                    fn = struct.unpack_from("<I", image, r + 4)[0]
                    if code_lo <= fn < code_hi:
                        print(f"{name}: {fn:#x}  (pair at {base + r:#x}, string at {string_va:#x})")
                        found = True
                r = image.find(ref, r + 1)
        at = image.find(needle, at + 1)
    if not found:
        print(f"{name}: not found in a name/function table")
