"""Every Lua function table of Wow.exe (3.3.5a 12340): runs of {const char* name, lua_CFunction fn}.

The client registers its Lua API (globals and each widget type's methods) from such tables. This
finds every run of at least three consecutive pairs whose name is a Lua identifier and whose
function lies in .text, and prints them as JSON: [{"table": address, "entries": [[name, fn], ...]}].

Usage: python -I tools/re/api-inventory.py > api.json
"""
import json
import re
import struct

import pefile

pe = pefile.PE(r"F:\Wow\wow_second\Wow.exe", fast_load=True)
base = pe.OPTIONAL_HEADER.ImageBase
image = bytes(pe.get_memory_mapped_image())
text = next(s for s in pe.sections if s.Name.startswith(b".text"))
code_lo, code_hi = base + text.VirtualAddress, base + text.VirtualAddress + text.Misc_VirtualSize
IDENT = re.compile(rb"[A-Za-z_][A-Za-z0-9_]{1,63}\0")


def name_at(va):
    o = va - base
    if not (0 <= o < len(image)):
        return None
    m = IDENT.match(image, o)
    return m.group()[:-1].decode() if m else None


tables = []
for section in pe.sections:
    if section.Name.rstrip(b"\0") not in (b".rdata", b".data"):
        continue
    lo = section.VirtualAddress
    hi = lo + section.Misc_VirtualSize
    o = lo - (lo % 4)
    run = []
    run_start = None
    while o + 8 <= hi:
        name_ptr, fn = struct.unpack_from("<II", image, o)
        name = name_at(name_ptr) if code_lo > name_ptr or name_ptr >= code_hi else None
        if name and code_lo <= fn < code_hi:
            if not run:
                run_start = o
            run.append([name, f"{fn:#x}"])
            o += 8
            continue
        if len(run) >= 3:
            tables.append({"table": f"{base + run_start:#x}", "entries": run})
        run = []
        o += 4
    if len(run) >= 3:
        tables.append({"table": f"{base + run_start:#x}", "entries": run})

print(json.dumps(tables, indent=1))
