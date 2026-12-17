"""Anno 1800 save reader: RDA V2.2 archive -> FileDB (V2/V3) documents -> Python tree.

Usage: python annosave.py <save.a7s> <outdir>
"""
import struct, sys, zlib, os
from dataclasses import dataclass, field

# ---------------- RDA V2.2 ----------------
RDA_MAGIC = b"Resource File V2.2"

def rda_list(data: bytes):
    """Yield (name, bytes) for every file in an RDA V2.2 archive."""
    assert data.startswith(RDA_MAGIC), "not RDA V2.2"
    # header: 18 magic + 766 unknown, then uint64 offset of first block
    off = struct.unpack_from("<Q", data, 784)[0]
    while off and off < len(data):
        flags, count, comp, uncomp, nxt = struct.unpack_from("<IIQQQ", data, off)
        if count:
            if flags & 4:  # memory-resident block: files packed together
                comp_sz, uncomp_sz = struct.unpack_from("<QQ", data, off - 16)
                hdr_off = off - 16 - comp
            else:
                hdr_off = off - comp
            hdr = data[hdr_off:hdr_off + comp]
            if flags & 1:
                hdr = zlib.decompress(hdr)
            if flags & 4:
                blob_comp = data[hdr_off - comp_sz:hdr_off]
                blob = zlib.decompress(blob_comp) if flags & 1 else blob_comp
            for i in range(count):
                e = hdr[i * 560:(i + 1) * 560]
                name = e[:520].decode("utf-16-le").split("\x00")[0]
                f_off, f_comp, f_size, ts, _ = struct.unpack_from("<QQQQQ", e, 520)
                if flags & 8:  # deleted
                    continue
                if flags & 4:
                    yield name, blob[f_off:f_off + f_size]
                else:
                    raw = data[f_off:f_off + f_comp]
                    yield name, zlib.decompress(raw) if flags & 1 else raw
        off = nxt

# ---------------- FileDB ----------------
@dataclass
class Node:
    name: str
    value: bytes | None = None          # attrib content
    children: list = field(default_factory=list)

    def find(self, name):
        return [c for c in self.children if c.name == name]

    def first(self, name):
        for c in self.children:
            if c.name == name:
                return c
        return None

    def walk(self):
        yield self
        for c in self.children:
            yield from c.walk()

MAGIC_V2 = bytes([8, 0, 0, 0, 0xFE, 0xFF, 0xFF, 0xFF])
MAGIC_V3 = bytes([8, 0, 0, 0, 0xFD, 0xFF, 0xFF, 0xFF])

def is_filedb(b: bytes):
    return b[-8:] in (MAGIC_V2, MAGIC_V3)

def _dict(b, off):
    n = struct.unpack_from("<i", b, off)[0]
    ids = struct.unpack_from(f"<{n}H", b, off + 4)
    p = off + 4 + 2 * n
    names = []
    for _ in range(n):
        e = b.index(b"\x00", p)
        names.append(b[p:e].decode("utf-8", "replace"))
        p = e + 1
    return dict(zip(ids, names))

def parse_filedb(b: bytes) -> Node:
    tags_off, attr_off = struct.unpack_from("<ii", b, len(b) - 16)
    tags, attrs = _dict(b, tags_off), _dict(b, attr_off)
    root = Node("<root>")
    stack = [root]
    p = 0
    end = min(tags_off, attr_off)
    while p < end and stack:
        size, nid = struct.unpack_from("<ii", b, p)
        p += 8
        nid &= 0xFFFF
        if nid >= 32768:
            val = b[p:p + size]
            p += (size + 7) // 8 * 8
            stack[-1].children.append(Node(attrs.get(nid, f"a{nid}"), val))
        elif nid != 0:
            n = Node(tags.get(nid, f"t{nid}"))
            stack[-1].children.append(n)
            stack.append(n)
        else:
            stack.pop()
            if len(stack) == 0:
                break
    return root

def maybe_nested(val: bytes):
    """Some attribs hold a whole nested FileDB document."""
    if val and len(val) > 24 and is_filedb(val):
        try:
            return parse_filedb(val)
        except Exception:
            return None
    return None

def i32(v): return struct.unpack("<i", v[:4])[0] if v and len(v) >= 4 else None
def i64(v): return struct.unpack("<q", v[:8])[0] if v and len(v) >= 8 else None
def f32(v): return struct.unpack("<f", v[:4])[0] if v and len(v) >= 4 else None

if __name__ == "__main__":
    src, out = sys.argv[1], sys.argv[2]
    os.makedirs(out, exist_ok=True)
    data = open(src, "rb").read()
    for name, blob in rda_list(data):
        dst = os.path.join(out, name.replace("/", "_"))
        open(dst, "wb").write(blob)
        print(f"{len(blob):>10}  {name}  filedb={is_filedb(blob)}")
