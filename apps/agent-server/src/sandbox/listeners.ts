export const listeners = `
import os, sys
apps = {}
inodes = {}
uid = str(os.getuid())
for name, address, allowed in (
    ("tcp", "127.0.0.1", ("00000000", "0100007F")),
    ("tcp6", "::1", ("0"*32, "0"*24+"01000000"))):
    path = "/proc/net/" + name
    if name == "tcp6" and not os.path.exists(path):
        continue
    with open(path) as stream:
        for line in stream:
            row = line.split()
            if len(row) < 10 or row[3] != "0A" or row[7] != uid:
                continue
            addr, raw = row[1].split(":")
            if addr in allowed:
                apps.setdefault(int(raw,16), address)
                inodes.setdefault(int(raw,16), set()).add(row[9])
`;
