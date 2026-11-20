"""The client's event numbers and names. Wow.exe fills its event name table at start-up with one
`mov dword ptr [table + 4 * number], "NAME"` (c7 05 addr imm32) per event; the number is what
FrameScript_SignalEvent (0x81b530) takes.

Usage: python -I tools/re/events.py [number (hex or decimal) | name substring]
"""
import re
import struct
import sys

import pefile

pe = pefile.PE(r"F:\Wow\wow_second\Wow.exe", fast_load=True)
base = pe.OPTIONAL_HEADER.ImageBase
image = pe.get_memory_mapped_image()


def string_at(va: int) -> str | None:
    off = va - base
    if not (0 <= off < len(image)):
        return None
    end = image.find(b"\0", off, off + 80)
    if end < 0:
        return None
    raw = image[off:end]
    if len(raw) < 3 or not all(c in b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_" for c in raw):
        return None
    return raw.decode()


# The table's first slot: the code indexes it as [reg + 0xc24eb0] (0x6141a7, 0x614310).
TABLE = 0xC24EB0
stores = {}
for m in re.finditer(rb"\xc7\x05(.{4})(.{4})", image, re.S):  # mov dword ptr [slot], imm32
    slot, value = struct.unpack("<II", m.group(1) + m.group(2))
    if (name := string_at(value)) is not None:
        stores.setdefault(slot, name)
# mov eax, imm32 then one or more mov dword ptr [slot], eax (a name shared by several slots).
for m in re.finditer(rb"\xb8(.{4})((?:\xa3.{4})+)", image, re.S):
    name = string_at(struct.unpack("<I", m.group(1))[0])
    if name is None:
        continue
    run = m.group(2)
    for k in range(0, len(run), 5):
        stores.setdefault(struct.unpack("<I", run[k + 1:k + 5])[0], name)
end = TABLE
while any(end + 4 * k in stores for k in range(1, 65)):
    end += 4
names = [stores.get(slot, "?") for slot in range(TABLE, end + 4, 4)]

query = sys.argv[1] if len(sys.argv) > 1 else ""
number = None
try:
    number = int(query, 0)
except ValueError:
    pass
for index, name in enumerate(names):
    if query == "" or (number is not None and index == number) or (number is None and query.upper() in name):
        print(f"0x{index:03x} {index:4}  {name}")
print(f"(table at 0x{TABLE:x}, {len(names)} events)", file=sys.stderr)
