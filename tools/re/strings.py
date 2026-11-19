"""List the strings a Wow.exe function refers to (pushes and moves of .rdata addresses), in order.

Usage: python -I tools/re/strings.py <hex va> [max bytes, default 0x1000]
"""
import sys

import capstone
import pefile

pe = pefile.PE(r"F:\Wow\wow_second\Wow.exe", fast_load=True)
base = pe.OPTIONAL_HEADER.ImageBase
image = bytes(pe.get_memory_mapped_image())


def cstring(va):
    o = va - base
    if not (0 <= o < len(image)):
        return None
    end = image.find(b"\0", o, o + 200)
    if end <= o:
        return None
    raw = image[o:end]
    if all(32 <= c < 127 for c in raw) and len(raw) >= 2:
        return raw.decode()
    return None


va = int(sys.argv[1], 16)
size = int(sys.argv[2], 16) if len(sys.argv) > 2 else 0x1000
md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
for ins in md.disasm(image[va - base: va - base + size], va):
    for token in ins.op_str.replace(",", " ").replace("[", " ").replace("]", " ").split():
        if token.startswith("0x") and len(token) >= 8:
            text = cstring(int(token, 16))
            if text:
                print(f"{ins.address:08x}  {ins.mnemonic} {text!r}")
    if ins.mnemonic == "int3":
        break
