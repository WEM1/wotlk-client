"""Find call sites (calls and tail jumps) of a function in Wow.exe, or instructions matching a text, in a code range.

Usage: python -I tools/re/xref.py calls <hex target>
       python -I tools/re/xref.py grep <hex from> <hex to> <substring of 'mnemonic op_str'>
"""
import struct
import sys

import capstone
import pefile

pe = pefile.PE(r"F:\Wow\wow_second\Wow.exe", fast_load=True)
base = pe.OPTIONAL_HEADER.ImageBase
image = pe.get_memory_mapped_image()
text = next(s for s in pe.sections if s.Name.startswith(b".text"))
start = base + text.VirtualAddress
end = start + text.Misc_VirtualSize

if sys.argv[1] == "calls":
    target = int(sys.argv[2], 16)
    data = image[start - base:end - base]
    for i in range(len(data) - 5):
        if data[i] in (0xE8, 0xE9):  # call, and jmp (tail calls)
            rel = struct.unpack_from("<i", data, i + 1)[0]
            if start + i + 5 + rel == target:
                print(hex(start + i), "jmp" if data[i] == 0xE9 else "")
else:
    lo, hi, needle = int(sys.argv[2], 16), int(sys.argv[3], 16), sys.argv[4]
    md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
    md.skipdata = True
    for ins in md.disasm(image[lo - base:hi - base], lo):
        line = f"{ins.mnemonic} {ins.op_str}"
        if needle in line:
            print(f"{ins.address:08x}  {line}")
