const helper = require("node-red-node-test-helper");
const ipNode = require("../nodes/image-preprocess.js");
const { PNG } = require("pngjs");

helper.init(require.resolve("node-red"));

// 2x2 PNG: (0,0) red, (1,0) green, (0,1) blue, (1,1) white
function png2x2() {
    const p = new PNG({ width: 2, height: 2 });
    const set = (i, r, g, b) => {
        p.data[i] = r;
        p.data[i + 1] = g;
        p.data[i + 2] = b;
        p.data[i + 3] = 255;
    };
    set(0, 255, 0, 0);
    set(4, 0, 255, 0);
    set(8, 0, 0, 255);
    set(12, 255, 255, 255);
    return PNG.sync.write(p);
}

// A real 1x1 PNG whose IHDR is patched to claim w x h. The CRC no longer
// matches, which never matters: the size guard must refuse it before pngjs
// gets to read a chunk.
function pngClaiming(w, h) {
    const buf = PNG.sync.write(new PNG({ width: 1, height: 1 }));
    buf.writeUInt32BE(w, 16);
    buf.writeUInt32BE(h, 20);
    return buf;
}

// A valid 3x3 Adam7-interlaced RGB PNG (pngjs cannot write interlaced
// files), row-major pixels: red, green, blue / yellow, cyan, magenta /
// (10,20,30), (200,100,50), (128,128,128).
const INTERLACED_3X3 = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAAGuTRJ+AAAAJUlEQVR4nGP4zwAC/xm4ROQaGhpALIYTKUYM//8zMPz//5/hPwCcBwwSrXBXLwAAAABJRU5ErkJggg==",
    "base64"
);

function crc32(buf) {
    let crc = 0xffffffff;
    for (let n = 0; n < buf.length; n++) {
        let c = (crc ^ buf[n]) & 0xff;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xffffffff) >>> 0;
}

// An interlaced 8x8 RGBA PNG whose IDAT inflates to `bytes` bytes (the
// header implies 271): a decompression bomb with valid CRCs.
function interlacedBomb(bytes) {
    const chunk = (type, data) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(td));
        return Buffer.concat([len, td, crc]);
    };
    const ihdr = Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 6, 0, 0, 1]);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", ihdr),
        chunk("IDAT", require("zlib").deflateSync(Buffer.alloc(bytes))),
        chunk("IEND", Buffer.alloc(0))
    ]);
}

// Run one message through a fresh image-preprocess node and hand back the
// output message or the reported error.
function runPreprocess(config, payload, check, done) {
    const flow = [
        Object.assign({ id: "n1", type: "image-preprocess", keepImage: false, wires: [["n2"]] }, config),
        { id: "n2", type: "helper" }
    ];
    helper.load(ipNode, flow, function () {
        const n1 = helper.getNode("n1"),
            n2 = helper.getNode("n2");
        const finish = (out) => {
            try {
                check(out);
                done();
            } catch (e) {
                done(e);
            }
        };
        n1.error = (err) => finish({ error: err });
        n2.on("input", (msg) => finish({ msg }));
        n1.receive({ payload });
    });
}

describe("image-preprocess Node", function () {
    beforeEach(function (done) {
        helper.startServer(done);
    });
    afterEach(function (done) {
        helper.unload().then(function () {
            helper.stopServer(done);
        });
    });

    it("should be loaded", function (done) {
        const flow = [{ id: "n1", type: "image-preprocess", name: "ip" }];
        helper.load(ipNode, flow, function () {
            try {
                expect(helper.getNode("n1").name).toBe("ip");
                done();
            } catch (e) {
                done(e);
            }
        });
    });

    it("decodes a PNG into a normalized NCHW tensor with exact values", function (done) {
        const flow = [
            {
                id: "n1",
                type: "image-preprocess",
                targetWidth: 2,
                targetHeight: 2,
                normalize: "0-1",
                layout: "nchw",
                channelOrder: "rgb",
                keepImage: false,
                wires: [["n2"]]
            },
            { id: "n2", type: "helper" }
        ];
        helper.load(ipNode, flow, function () {
            const n2 = helper.getNode("n2"),
                n1 = helper.getNode("n1");
            n2.on("input", function (msg) {
                try {
                    expect(msg.tensorShape).toEqual([1, 3, 2, 2]);
                    // R channel of the 4 pixels: red,green,blue,white -> [1,0,0,1]
                    expect(msg.payload[0]).toBeCloseTo(1, 5);
                    expect(msg.payload[3]).toBeCloseTo(1, 5);
                    // G channel starts at index 4: [0,1,0,1]
                    expect(msg.payload[5]).toBeCloseTo(1, 5);
                    // B channel starts at index 8: [0,0,1,1]
                    expect(msg.payload[10]).toBeCloseTo(1, 5);
                    done();
                } catch (e) {
                    done(e);
                }
            });
            n1.receive({ payload: png2x2() });
        });
    });

    it("keeps the resized image on msg.image when keepImage is on", function (done) {
        const flow = [
            {
                id: "n1",
                type: "image-preprocess",
                targetWidth: 2,
                targetHeight: 2,
                normalize: "0-1",
                keepImage: true,
                wires: [["n2"]]
            },
            { id: "n2", type: "helper" }
        ];
        helper.load(ipNode, flow, function () {
            const n2 = helper.getNode("n2"),
                n1 = helper.getNode("n1");
            n2.on("input", function (msg) {
                try {
                    expect(Buffer.isBuffer(msg.image)).toBe(true);
                    expect(msg.preprocess.width).toBe(2);
                    done();
                } catch (e) {
                    done(e);
                }
            });
            n1.receive({ payload: png2x2() });
        });
    });

    it("errors on a non-image payload", function (done) {
        const flow = [
            { id: "n1", type: "image-preprocess", wires: [["n2"]] },
            { id: "n2", type: "helper" }
        ];
        helper.load(ipNode, flow, function () {
            const n1 = helper.getNode("n1");
            n1.on("call:error", function () {
                done();
            });
            n1.receive({ payload: "not an image" });
        });
    });
});

describe("image-preprocess hardening", function () {
    beforeEach(function (done) {
        helper.startServer(done);
    });
    afterEach(function (done) {
        helper.unload().then(function () {
            helper.stopServer(done);
        });
    });

    it("clamps a negative / absurd target size instead of failing every message", function (done) {
        const flow = [
            { id: "n1", type: "image-preprocess", targetWidth: -5, targetHeight: 99999999, wires: [["n2"]] },
            { id: "n2", type: "helper" }
        ];
        helper.load(ipNode, flow, function () {
            const n1 = helper.getNode("n1");
            try {
                expect(n1.targetWidth).toBe(1);
                expect(n1.targetHeight).toBe(4096);
                done();
            } catch (e) {
                done(e);
            }
        });
    });

    it("refuses a PNG whose header claims 20000x20000 before decoding it (no 1.6 GB allocation)", function (done) {
        const flow = [
            { id: "n1", type: "image-preprocess", wires: [["n2"]] },
            { id: "n2", type: "helper" }
        ];
        helper.load(ipNode, flow, function () {
            const n1 = helper.getNode("n1");
            const statuses = [];
            n1.status = (s) => statuses.push(s);
            const before = process.memoryUsage().arrayBuffers;
            const started = Date.now();
            n1.error = function (err) {
                try {
                    expect(String(err.message || err)).toMatch(/image too large: 20000x20000 \(400\.0 MP\)/);
                    expect(Date.now() - started).toBeLessThan(500);
                    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(16 * 1024 * 1024);
                    // Short class in the status line, the full text goes to node.error.
                    expect(statuses[statuses.length - 1]).toMatchObject({ fill: "red", text: "image too large" });
                    done();
                } catch (e) {
                    done(e);
                }
            };
            n1.receive({ payload: pngClaiming(20000, 20000) });
        });
    });

    it("keeps the status text short for any failure", function (done) {
        const flow = [{ id: "n1", type: "image-preprocess", wires: [[]] }];
        helper.load(ipNode, flow, function () {
            const n1 = helper.getNode("n1");
            const statuses = [];
            n1.status = (s) => statuses.push(s);
            n1.error = function (err) {
                try {
                    expect(String(err.message || err)).toBe("input is not a Buffer (expected a PNG/JPEG image)");
                    expect(statuses[statuses.length - 1].text).toBe("not an image");
                    expect(statuses[statuses.length - 1].text.length).toBeLessThanOrEqual(25);
                    done();
                } catch (e) {
                    done(e);
                }
            };
            n1.receive({ payload: { not: "an image" } });
        });
    });

    describe("mean/std follow the colour channel, not the tensor position", function () {
        // A pure red 2x2 image: R = 1, G = 0, B = 0 after /255.
        function redPng() {
            const p = new PNG({ width: 2, height: 2 });
            for (let i = 0; i < 16; i += 4) {
                p.data[i] = 255;
                p.data[i + 3] = 255;
            }
            return PNG.sync.write(p);
        }
        const R = (1 - 0.485) / 0.229,
            G = (0 - 0.456) / 0.224,
            B = (0 - 0.406) / 0.225;
        const firstOfEachChannel = (t) => [t[0], t[4], t[8]];

        it("imagenet + bgr: the B tensor channel uses the B mean/std, R uses R", function (done) {
            runPreprocess(
                { targetWidth: 2, targetHeight: 2, normalize: "imagenet", channelOrder: "bgr", layout: "nchw" },
                redPng(),
                (out) => {
                    expect(out.error).toBeUndefined();
                    const got = firstOfEachChannel(out.msg.payload);
                    [B, G, R].forEach((v, i) => expect(got[i]).toBeCloseTo(v, 4));
                },
                done
            );
        });

        it("imagenet + rgb is unchanged", function (done) {
            runPreprocess(
                { targetWidth: 2, targetHeight: 2, normalize: "imagenet", channelOrder: "rgb", layout: "nchw" },
                redPng(),
                (out) => {
                    const got = firstOfEachChannel(out.msg.payload);
                    [R, G, B].forEach((v, i) => expect(got[i]).toBeCloseTo(v, 4));
                },
                done
            );
        });

        it("custom mean + bgr in NHWC: meanR lands on the R value (last tensor channel)", function (done) {
            runPreprocess(
                {
                    targetWidth: 2,
                    targetHeight: 2,
                    normalize: "custom",
                    channelOrder: "bgr",
                    layout: "nhwc",
                    meanR: 0.5,
                    meanG: 0,
                    meanB: 0,
                    stdR: 1,
                    stdG: 1,
                    stdB: 1
                },
                redPng(),
                (out) => {
                    expect(Array.from(out.msg.payload.slice(0, 3))).toEqual([0, 0, 0.5]);
                },
                done
            );
        });
    });

    it("decodes a legitimate interlaced PNG", function (done) {
        runPreprocess(
            {
                targetWidth: 3,
                targetHeight: 3,
                normalize: "0-255",
                layout: "nhwc",
                channelOrder: "rgb",
                resize: "nearest"
            },
            INTERLACED_3X3,
            (out) => {
                expect(out.error).toBeUndefined();
                expect(out.msg.tensorShape).toEqual([1, 3, 3, 3]);
                expect(Array.from(out.msg.payload.slice(0, 9))).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255]);
                expect(Array.from(out.msg.payload.slice(18, 27))).toEqual([10, 20, 30, 200, 100, 50, 128, 128, 128]);
            },
            done
        );
    });

    it("refuses an interlaced 8x8 PNG whose data inflates to 32 MB before pngjs inflates it", function (done) {
        const bomb = interlacedBomb(32 * 1024 * 1024);
        const before = process.memoryUsage().arrayBuffers;
        runPreprocess(
            {},
            bomb,
            (out) => {
                expect(out.msg).toBeUndefined();
                expect(String(out.error.message || out.error)).toMatch(
                    /inflates to more than the 271 bytes a 8x8 image holds/
                );
                expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(16 * 1024 * 1024);
            },
            done
        );
    });
});
