# Ghidra (Jython) post-script: prints the decompiled C of functions of the analysed Wow.exe.
# Run through tools/re/decompile.sh, which calls analyzeHeadless on the project made by
#   analyzeHeadless C:\Users\Robin\tools\ghidra-projects wow335 -import F:\Wow\wow_second\Wow.exe
# Arguments: hex addresses (a function containing each is decompiled), or "callers:<hex>" for the
# functions that call it. Output goes to the file named by the environment variable DECOMPILE_OUT.
#@category wotlk-web

import os
from ghidra.app.decompiler import DecompInterface
from ghidra.util.task import ConsoleTaskMonitor

program = currentProgram
listing = program.getListing()
functions = program.getFunctionManager()
decompiler = DecompInterface()
decompiler.openProgram(program)
monitor = ConsoleTaskMonitor()
out = []


def address(text):
    return program.getAddressFactory().getDefaultAddressSpace().getAddress(int(text, 16))


def decompile(fn):
    result = decompiler.decompileFunction(fn, 120, monitor)
    code = result.getDecompiledFunction()
    out.append("// ---- %s @ %s" % (fn.getName(), fn.getEntryPoint()))
    out.append(code.getC() if code else "// (decompilation failed: %s)" % result.getErrorMessage())


for arg in getScriptArgs():
    if arg.startswith("callers:"):
        target = address(arg.split(":", 1)[1])
        seen = set()
        for ref in getReferencesTo(target):
            fn = functions.getFunctionContaining(ref.getFromAddress())
            if fn and fn.getEntryPoint() not in seen:
                seen.add(fn.getEntryPoint())
                out.append("// caller %s at %s" % (fn.getName(), ref.getFromAddress()))
        continue
    fn = functions.getFunctionContaining(address(arg))
    if fn is None:
        out.append("// no function at %s" % arg)
    else:
        decompile(fn)

path = os.environ.get("DECOMPILE_OUT")
text = "\n".join(out)
if path:
    with open(path, "w") as handle:
        handle.write(text)
else:
    print(text)
