# The training world server with gdb, to get a backtrace when it crashes (server/debug/up-gdb.sh).
FROM wotlk-web/ac-worldserver:training
USER root
RUN apt-get update && apt-get install -y --no-install-recommends gdb && rm -rf /var/lib/apt/lists/*
USER acore
