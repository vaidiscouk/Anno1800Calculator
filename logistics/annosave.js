// Anno 1800 save reader for the browser (and Node for tests).
// RDA V2.2 archive -> zlib -> FileDB V2/V3 tree. Read-only.
// Needs fflate (vendor/fflate.min.js in the browser, require("./vendor/fflate.min.js") in Node).
(function (root) {
    "use strict";
    const fflate = root.fflate || (typeof require === "function" ? require("./vendor/fflate.min.js") : null);

    // Anno pads compressed data after the end of the stream; fflate stops at the end marker.
    const inflate = bytes => fflate.unzlibSync(bytes);

    // file: a File or Blob
    async function rdaFiles(file) {
        const u64 = (dv, o) => Number(dv.getBigUint64(o, true));
        const read = async (o, n) => new DataView(await file.slice(o, o + n).arrayBuffer());
        const magic = new TextDecoder().decode(await file.slice(0, 18).arrayBuffer());
        if (magic !== "Resource File V2.2") throw new Error("not an Anno save (RDA V2.2)");
        let off = u64(await read(784, 8), 0);
        const out = [];
        while (off && off < file.size) {
            const b = await read(off, 32);
            const flags = b.getUint32(0, true), count = b.getUint32(4, true), comp = u64(b, 8), next = u64(b, 24);
            if (count) {
                let hdrOff = off - comp, blob = null;
                if (flags & 4) {                                   // memory-resident block
                    const m = await read(off - 16, 16);
                    const compSz = u64(m, 0);
                    hdrOff = off - 16 - comp;
                    const raw = new Uint8Array(await file.slice(hdrOff - compSz, hdrOff).arrayBuffer());
                    blob = flags & 1 ? inflate(raw) : raw;
                }
                let hdr = new Uint8Array(await file.slice(hdrOff, hdrOff + comp).arrayBuffer());
                if (flags & 1) hdr = inflate(hdr);
                const hv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
                for (let i = 0; i < count; i++) {
                    const e = i * 560;
                    const name = new TextDecoder("utf-16le").decode(hdr.subarray(e, e + 520)).split("\0")[0];
                    const fo = u64(hv, e + 520), fc = u64(hv, e + 528), fs = u64(hv, e + 536);
                    if (flags & 8) continue;
                    out.push({ name, get: async () => {
                        if (blob) return blob.subarray(fo, fo + fs);
                        const raw = new Uint8Array(await file.slice(fo, fo + fc).arrayBuffer());
                        return flags & 1 ? inflate(raw) : raw;
                    } });
                }
            }
            off = next;
        }
        return out;
    }

    // Node: { n: name, c: [children] } for tags, { n: name, v: Uint8Array } for attributes
    function parseFileDB(b) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
        const L = b.byteLength;
        const tagsOff = dv.getInt32(L - 16, true), attrOff = dv.getInt32(L - 12, true);
        const dict = off => {
            const n = dv.getInt32(off, true), ids = [];
            for (let i = 0; i < n; i++) ids.push(dv.getUint16(off + 4 + 2 * i, true));
            let p = off + 4 + 2 * n; const map = new Map();
            for (let i = 0; i < n; i++) { let e = p; while (b[e] !== 0) e++; map.set(ids[i], new TextDecoder().decode(b.subarray(p, e))); p = e + 1; }
            return map;
        };
        const tags = dict(tagsOff), attrs = dict(attrOff);
        const root = { n: "<root>", c: [] }, stack = [root];
        let p = 0, nodes = 0;
        const end = Math.min(tagsOff, attrOff);
        while (p < end && stack.length) {
            const size = dv.getInt32(p, true), id = dv.getInt32(p + 4, true) & 0xFFFF;
            p += 8;
            if (id >= 32768) {
                stack[stack.length - 1].c.push({ n: attrs.get(id) || "a" + id, v: b.subarray(p, p + size) });
                p += Math.ceil(size / 8) * 8; nodes++;
            } else if (id !== 0) {
                const t = { n: tags.get(id) || "t" + id, c: [] };
                stack[stack.length - 1].c.push(t); stack.push(t); nodes++;
            } else stack.pop();
        }
        return { root, nodes };
    }

    // ---- tree helpers ----
    const first = (n, ...path) => { for (const name of path) { n = n && n.c && n.c.find(x => x.n === name); } return n; };
    const all = (n, name) => (n && n.c ? n.c.filter(x => x.n === name) : []);
    const dv = v => new DataView(v.buffer, v.byteOffset, v.byteLength);
    const i32 = v => (v && v.byteLength >= 4 ? dv(v).getInt32(0, true) : 0);
    const u16 = v => (v && v.byteLength >= 2 ? dv(v).getUint16(0, true) : 0);
    const i64 = v => (v && v.byteLength >= 8 ? Number(dv(v).getBigInt64(0, true)) : 0);
    const f32 = v => (v && v.byteLength >= 4 ? dv(v).getFloat32(0, true) : 0);
    const utf16 = v => (v ? new TextDecoder("utf-16le").decode(v).replace(/\0+$/, "") : "");
    // maps are stored as alternating key attribute (a32768) / value tag (t1)
    const pairs = n => { const k = all(n, "a32768"), t = all(n, "t1"); return k.map((x, i) => [x, t[i]]); };

    // Read a save and call onSession(sessionGuid, sessionRoot) for each region, one at a time,
    // so only one region's tree is held in memory. Returns the main tree and timings.
    async function readSave(file, onSession) {
        const t0 = Date.now();
        const files = await rdaFiles(file);
        const entry = files.find(f => f.name === "data.a7s");
        if (!entry) throw new Error("data.a7s not found in the save");
        const raw = inflate(await entry.get());
        const main = parseFileDB(raw);
        let nodes = main.nodes, regions = 0;
        for (const s of all(first(main.root, "MetaGameManager", "GameSessions"), "t1")) {
            const bd = first(s, "SessionData", "BinaryData");
            if (!bd || !bd.v) continue;
            const sguid = i32(first(s, "SessionDesc", "SessionGUID") && first(s, "SessionDesc", "SessionGUID").v);
            const sp = parseFileDB(bd.v);
            nodes += sp.nodes; regions++;
            if (onSession) onSession(sguid, sp.root);
            bd.v = null;                                       // let the region's bytes go
        }
        return { main: main.root, nodes, regions, rawMB: raw.byteLength / 1048576, ms: Date.now() - t0 };
    }

    const api = { inflate, rdaFiles, parseFileDB, readSave, first, all, pairs, i32, u16, i64, f32, utf16 };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoSave = api;
})(typeof window !== "undefined" ? window : globalThis);
