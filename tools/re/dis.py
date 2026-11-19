"""Disassemble a function of Wow.exe (3.3.5a 12340) by virtual address.

Usage: python -I tools/re/dis.py <hex va> [max bytes] [--calls]
Follows the bytes linearly up to max bytes (default 0x600) and stops after a ret that is not
jumped over by a later branch target. Prints call targets and float constants it reads.
"""
import struct
import sys

import capstone
import pefile

EXE = r"F:\Wow\wow_second\Wow.exe"
pe = pefile.PE(EXE, fast_load=True)
base = pe.OPTIONAL_HEADER.ImageBase
image = pe.get_memory_mapped_image()


def read(va, n):
    return image[va - base: va - base + n]


def f32(va):
    return struct.unpack("<f", read(va, 4))[0]


def f64(va):
    return struct.unpack("<d", read(va, 8))[0]


def main():
    va = int(sys.argv[1], 16)
    size = int(sys.argv[2], 16) if len(sys.argv) > 2 and not sys.argv[2].startswith("--") else 0x600
    calls_only = "--calls" in sys.argv
    md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
    md.detail = False
    code = read(va, size)
    targets = set()
    insns = list(md.disasm(code, va))
    for i in insns:
        if i.mnemonic.startswith("j") and i.op_str.startswith("0x"):
            targets.add(int(i.op_str, 16))
    furthest = va
    for i in insns:
        if i.mnemonic.startswith("j") and i.op_str.startswith("0x"):
            furthest = max(furthest, int(i.op_str, 16))
        note = ""
        for token in i.op_str.replace("[", " ").replace("]", " ").replace(",", " ").split():
            if token.startswith("0x") and len(token) >= 8:
                addr = int(token, 16)
                if 0x9f0000 <= addr <= 0xc00000 and ("fld" in i.mnemonic or "fcom" in i.mnemonic or "fmul" in i.mnemonic or "fadd" in i.mnemonic or "fsub" in i.mnemonic or "fdiv" in i.mnemonic or "movss" in i.mnemonic or "comiss" in i.mnemonic or "mulss" in i.mnemonic):
                    note = f"   ; dword={f32(addr)!r} qword={f64(addr)!r}"
        if not calls_only or i.mnemonic == "call":
            mark = ">" if i.address in targets else " "
            print(f"{mark}{i.address:08x}  {i.mnemonic:8} {i.op_str}{note}")
        if i.mnemonic == "ret" and i.address >= furthest and "--all" not in sys.argv:
            break


main()
