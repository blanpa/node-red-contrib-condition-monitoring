const helper = require("node-red-node-test-helper");
const vaNode = require("../nodes/vision-annotator.js");
const { PNG } = require("pngjs");

helper.init(require.resolve("node-red"));

// A real 1x1 PNG whose IHDR is patched to claim w x h (see image-preprocess_spec).
function pngClaiming(w, h) {
    const buf = PNG.sync.write(new PNG({ width: 1, height: 1 }));
    buf.writeUInt32BE(w, 16);
    buf.writeUInt32BE(h, 20);
    return buf;
}

function run(config, msg, check, done) {
    const flow = [
        Object.assign({ id: "n1", type: "vision-annotator", wires: [["n2"]] }, config),
        { id: "n2", type: "helper" }
    ];
    helper.load(vaNode, flow, function () {
        const n2 = helper.getNode("n2"),
            n1 = helper.getNode("n1");
        n2.on("input", function (m) {
            try {
                check(m);
                done();
            } catch (e) {
                done(e);
            }
        });
        n1.receive(msg);
    });
}

// A valid 3x3 Adam7-interlaced RGB PNG (see image-preprocess_spec).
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

// An interlaced 8x8 RGBA PNG with valid CRCs whose IDAT inflates to `bytes`
// (the header implies 271): a decompression bomb.
function interlacedBomb(bytes) {
    const chunk = (type, data) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(td));
        return Buffer.concat([len, td, crc]);
    };
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 6, 0, 0, 1])),
        chunk("IDAT", require("zlib").deflateSync(Buffer.alloc(bytes))),
        chunk("IEND", Buffer.alloc(0))
    ]);
}

// Load one node, feed it `msgs` and collect what it sends, warns and errors.
function collect(config, msgs, done, check) {
    const flow = [
        Object.assign({ id: "n1", type: "vision-annotator", wires: [["n2"]] }, config),
        { id: "n2", type: "helper" }
    ];
    // Warnings issued from the constructor go through the runtime log.
    helper.load(vaNode, flow, function () {
        const n1 = helper.getNode("n1"),
            n2 = helper.getNode("n2");
        const out = { sent: [], warnings: [], errors: [] };
        out.startupWarnings = helper
            .log()
            .args.map((a) => a[0])
            .filter((e) => e && e.id === "n1" && e.level === 30)
            .map((e) => String(e.msg));
        n1.warn = (w) => out.warnings.push(String(w));
        n1.error = (e) => out.errors.push(String((e && e.message) || e));
        n2.on("input", (m) => out.sent.push(m));
        msgs.forEach((m) => n1.receive(m));
        setTimeout(() => {
            try {
                check(out);
                done();
            } catch (e) {
                done(e);
            }
        }, 50);
    });
}

describe("vision-annotator Node", function () {
    beforeEach(function (done) {
        helper.startServer(done);
    });
    afterEach(function (done) {
        helper.unload().then(function () {
            helper.stopServer(done);
        });
    });

    it("should be loaded", function (done) {
        helper.load(vaNode, [{ id: "n1", type: "vision-annotator", name: "va" }], function () {
            try {
                expect(helper.getNode("n1").name).toBe("va");
                done();
            } catch (e) {
                done(e);
            }
        });
    });

    it("boxes (xyxy) -> PNG + box annotations", function (done) {
        run(
            { mode: "boxes", boxFormat: "xyxy", canvasWidth: 100, canvasHeight: 100, scoreThreshold: 0.3 },
            { prediction: [10, 10, 40, 40, 0.9, 0, 50, 20, 90, 70, 0.8, 1], mlInference: { outputShape: [1, 2, 6] } },
            function (m) {
                expect(Buffer.isBuffer(m.payload)).toBe(true);
                expect(m.contentType).toBe("image/png");
                expect(m.annotations.mode).toBe("boxes");
                expect(m.annotations.count).toBe(2);
                expect(m.annotations.boxes[0].x1).toBe(10);
                expect(m.annotations.classesPresent).toEqual([0, 1]);
            },
            done
        );
    });

    it("classification applies softmax to logits", function (done) {
        // Raw logits (negative values, not summing to 1), as the bundled ONNX
        // classifiers output them. (The old input [0.1, 0.7, 0.15, 0.05] is a
        // probability vector, which is now used as is — see below.)
        run(
            { mode: "classification", canvasWidth: 80, canvasHeight: 30 },
            { prediction: [-1.2, 2.3, 0.4, -0.3], mlInference: { outputShape: [1, 4] } },
            function (m) {
                expect(m.annotations.mode).toBe("classification");
                expect(m.annotations.topClass).toBe(1);
                expect(m.annotations.topScore).toBeCloseTo(0.7974, 3); // softmax of the logits
                expect(m.annotations.topK[1].score).toBeCloseTo(0.1193, 3);
            },
            done
        );
    });

    it("segmentation argmax -> classesPresent", function (done) {
        // [1,3,2,2] logits: pixel0 class1 wins, others class2 wins
        const ch0 = [0, 0, 0, 0];
        const ch1 = [5, 0, 0, 0];
        const ch2 = [0, 5, 5, 5];
        run(
            { mode: "segmentation", canvasWidth: 16, canvasHeight: 16 },
            { prediction: ch0.concat(ch1, ch2), mlInference: { outputShape: [1, 3, 2, 2] } },
            function (m) {
                expect(m.annotations.mode).toBe("segmentation");
                expect(m.annotations.classesPresent).toEqual([1, 2]);
                expect(m.annotations.maskClassCounts["1"]).toBe(1);
                expect(m.annotations.maskClassCounts["2"]).toBe(3);
            },
            done
        );
    });

    it("anomaly -> thresholded region metrics", function (done) {
        // 4x4 field, a 2x2 block of 1.0 at rows1-2/cols1-2 (4 px), rest 0
        const f = [];
        for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) f.push(y >= 1 && y <= 2 && x >= 1 && x <= 2 ? 1 : 0);
        run(
            { mode: "anomaly", canvasWidth: 32, canvasHeight: 32, threshold: 0.5 },
            { prediction: f, mlInference: { outputShape: [1, 1, 4, 4] } },
            function (m) {
                expect(m.annotations.mode).toBe("anomaly");
                expect(m.annotations.regionCount).toBe(1);
                expect(m.annotations.maxScore).toBeCloseTo(1, 5);
                expect(m.annotations.anomalyFraction).toBeCloseTo(4 / 16, 5);
            },
            done
        );
    });
});

// ---------------------------------------------------------------------------
// Hardening: hostile / malformed tensors must not hang or mis-render
// ---------------------------------------------------------------------------
describe("vision-annotator hardening", function () {
    beforeEach(function (done) {
        helper.startServer(done);
    });
    afterEach(function (done) {
        helper.unload().then(function () {
            helper.stopServer(done);
        });
    });

    function runErr(config, msg, check, done) {
        const flow = [Object.assign({ id: "n1", type: "vision-annotator", wires: [[]] }, config)];
        helper.load(vaNode, flow, function () {
            const n1 = helper.getNode("n1");
            n1.error = function (err) {
                try {
                    check(err);
                    done();
                } catch (e) {
                    done(e);
                }
            };
            n1.receive(msg);
        });
    }

    it("drops boxes with non-finite coordinates instead of looping forever", function (done) {
        run(
            { mode: "boxes", scoreThreshold: 0.3 },
            {
                prediction: [
                    [0, 0, Infinity, 10, 0.9, 0],
                    [NaN, 0, 10, 10, 0.9, 0],
                    [10, 10, 50, 50, NaN, 0],
                    [10, 10, 50, 50, 0.9, 1]
                ]
            },
            function (m) {
                expect(m.annotations.count).toBe(1);
                expect(m.annotations.boxes[0]).toMatchObject({ x1: 10, y1: 10, x2: 50, y2: 50, class: 1 });
            },
            done
        );
    });

    it("renders a huge-but-finite box quickly (drawing is clipped to the canvas)", function (done) {
        const started = Date.now();
        run(
            { mode: "boxes", scoreThreshold: 0.3 },
            { prediction: [[-1e15, -1e15, 1e15, 1e15, 0.9, 0]] },
            function (m) {
                expect(m.annotations.count).toBe(1);
                expect(Date.now() - started).toBeLessThan(1500);
            },
            done
        );
    });

    it("clips polygon / obb edges that leave the canvas (no multi-second line walk)", function (done) {
        const started = Date.now();
        run(
            { mode: "polygons" },
            { prediction: [0, 0, 2e12, 1e12, 5, 5] },
            function (m) {
                expect(m.annotations.count).toBe(1);
                expect(Date.now() - started).toBeLessThan(1500);
            },
            done
        );
    });

    it("an off-canvas coordinate beyond 32 bits is not wrapped back onto the canvas", function (done) {
        // 2**32 + 5 used to be painted in column 5 via `x | 0`.
        run(
            { mode: "keypoints", canvasWidth: 16, canvasHeight: 16, pointRadius: 1, kpThreshold: 0.5 },
            { prediction: [4294967301, 8, 0.9] },
            function (m) {
                const png = require("pngjs").PNG.sync.read(m.payload);
                // Pixel (5,8) must still be the blank background colour.
                const i = (8 * 16 + 5) * 4;
                expect([png.data[i], png.data[i + 1], png.data[i + 2]]).toEqual([32, 36, 44]);
            },
            done
        );
    });

    it("accepts a typed-array prediction (Float32Array)", function (done) {
        run(
            { mode: "boxes", scoreThreshold: 0.3 },
            { prediction: new Float32Array([10, 10, 50, 50, 0.9, 1]) },
            function (m) {
                expect(m.annotations.count).toBe(1);
                expect(m.annotations.boxes[0].class).toBe(1);
            },
            done
        );
    });

    it("rejects a declared shape that claims more elements than the data holds", function (done) {
        runErr(
            { mode: "boxes" },
            { prediction: [[10, 10, 50, 50, 0.9, 1]], mlInference: { outputShape: [1, 1000000000, 6] } },
            function (err) {
                expect(String(err.message || err)).toMatch(/shape needs 6000000000 values/);
            },
            done
        );
    });

    it("shows a short class in the status and the full text in the error", function (done) {
        const flow = [{ id: "n1", type: "vision-annotator", mode: "boxes", wires: [[]] }];
        helper.load(vaNode, flow, function () {
            const n1 = helper.getNode("n1");
            const statuses = [];
            n1.status = (s) => statuses.push(s);
            n1.error = function (err) {
                try {
                    expect(String(err.message || err)).toMatch(
                        /boxes shape needs 6000000000 values but the data has only 6/
                    );
                    expect(statuses[statuses.length - 1]).toMatchObject({ fill: "red", text: "shape mismatch" });
                    done();
                } catch (e) {
                    done(e);
                }
            };
            n1.receive({ prediction: [[10, 10, 50, 50, 0.9, 1]], mlInference: { outputShape: [1, 1000000000, 6] } });
        });
    });

    it("refuses a background PNG whose header claims 20000x20000 instead of decoding it", function (done) {
        const before = process.memoryUsage().arrayBuffers;
        runErr(
            { mode: "boxes" },
            { prediction: [[10, 10, 50, 50, 0.9, 1]], image: pngClaiming(20000, 20000) },
            function (err) {
                expect(String(err.message || err)).toMatch(/image too large: 20000x20000/);
                expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(16 * 1024 * 1024);
            },
            done
        );
    });

    it("skips a box with a non-finite class index with a warning instead of failing the frame", function (done) {
        const flow = [
            { id: "n1", type: "vision-annotator", mode: "boxes", scoreThreshold: 0.3, wires: [["n2"]] },
            { id: "n2", type: "helper" }
        ];
        helper.load(vaNode, flow, function () {
            const n1 = helper.getNode("n1"),
                n2 = helper.getNode("n2");
            const warnings = [];
            n1.warn = (w) => warnings.push(String(w));
            n1.error = (e) => done(new Error("frame failed: " + (e.message || e)));
            n2.on("input", function (m) {
                try {
                    expect(m.annotations.count).toBe(1);
                    expect(m.annotations.boxes[0]).toMatchObject({ x1: 10, y1: 10, x2: 50, y2: 50, class: 1 });
                    expect(warnings).toEqual([expect.stringMatching(/skipped 2 boxes with a non-finite class index/)]);
                    done();
                } catch (e) {
                    done(e);
                }
            });
            n1.receive({
                prediction: [
                    [0, 0, 20, 20, 0.9, NaN],
                    [5, 5, 25, 25, 0.9, Infinity],
                    [10, 10, 50, 50, 0.9, 1]
                ]
            });
        });
    });

    it("clamps nonsensical config instead of failing every message", function (done) {
        run(
            { mode: "boxes", canvasWidth: -5, canvasHeight: 0, boxThickness: -3, alpha: 7 },
            { prediction: [[0, 0, 1, 1, 0.9, 0]] },
            function (m) {
                expect(m.annotations.width).toBe(1);
                expect(m.annotations.height).toBe(1);
            },
            done
        );
    });

    it("throttles editor previews to the latest frame of a burst", function () {
        // The test helper's RED has no `comms`, so drive the node through a
        // minimal stand-in runtime that records what would reach the editor.
        const EventEmitter = require("events");
        const published = [];
        let Ctor = null;
        const RED = {
            util: {
                getMessageProperty: (m, p) =>
                    p.split(".").reduce((a, k) => (a === null || a === undefined ? undefined : a[k]), m)
            },
            comms: {
                publish: (topic, data) => {
                    if (data && data.data) published.push(topic);
                }
            },
            nodes: {
                createNode(n, cfg) {
                    const emitter = new EventEmitter();
                    n.id = cfg.id;
                    n.on = emitter.on.bind(emitter);
                    n.emit = emitter.emit.bind(emitter);
                    n.status = () => {};
                    n.error = () => {};
                    n.send = () => {};
                },
                registerType(name, ctor) {
                    Ctor = ctor;
                }
            }
        };
        vaNode(RED);
        const node = new Ctor({ id: "p1", mode: "boxes" });
        // The clock is frozen for the burst: on a slow or busy machine 25
        // rendered frames take longer than the throttle interval in real time,
        // and the test would then count extra (legitimate) frames.
        jest.useFakeTimers();
        try {
            for (let i = 0; i < 25; i++) {
                node.emit(
                    "input",
                    { prediction: [[0, 0, 10, 10, 0.9, 0]] },
                    () => {},
                    () => {}
                );
            }
            jest.advanceTimersByTime(1000);
            // One leading frame + one trailing frame for the whole burst.
            expect(published).toEqual(["vision-annotator-preview/p1", "vision-annotator-preview/p1"]);
            node.emit("close");
        } finally {
            jest.useRealTimers();
        }
    });
});

describe("vision-annotator review fixes", function () {
    beforeEach(function (done) {
        helper.startServer(done);
    });
    afterEach(function (done) {
        helper.unload().then(function () {
            helper.stopServer(done);
        });
    });

    it("classification keeps a probability vector as is instead of softmaxing it again", function (done) {
        collect({ mode: "classification" }, [{ prediction: [0.9, 0.05, 0.05] }], done, (out) => {
            expect(out.errors).toEqual([]);
            expect(out.sent[0].annotations.topClass).toBe(0);
            expect(out.sent[0].annotations.topScore).toBe(0.9);
        });
    });

    it("classification over 1000 probabilities reports the real top score, not ~0 %", function (done) {
        const probs = new Array(1000).fill(0.1 / 999);
        probs[7] = 0.9;
        collect({ mode: "classification" }, [{ prediction: probs }], done, (out) => {
            expect(out.sent[0].annotations.topClass).toBe(7);
            expect(out.sent[0].annotations.topScore).toBeCloseTo(0.9, 4);
        });
    });

    it("classification still softmaxes values in [0,1] that do not sum to 1 (logits)", function (done) {
        collect({ mode: "classification" }, [{ prediction: [0.9, 0.5, 0.5] }], done, (out) => {
            // softmax([0.9, 0.5, 0.5]) = 0.4272 / 0.2864 / 0.2864
            expect(out.sent[0].annotations.topScore).toBeCloseTo(0.4272, 3);
        });
    });

    it("keypoints accept a flat skeleton list by pairing it up", function (done) {
        collect(
            { mode: "keypoints", skeleton: "[0,1,1,2]" },
            [{ prediction: [10, 10, 1, 20, 20, 1, 30, 30, 1] }],
            done,
            (out) => {
                expect(out.errors).toEqual([]);
                expect(out.sent).toHaveLength(1);
                expect(out.sent[0].annotations.visibleCount).toBe(3);
                expect(helper.getNode("n1").skeleton).toEqual([
                    [0, 1],
                    [1, 2]
                ]);
            }
        );
    });

    it("keypoints with an invalid skeleton warn once at startup and draw without edges", function (done) {
        collect(
            { mode: "keypoints", skeleton: "[[0,1],[2]]" },
            [{ prediction: [10, 10, 1, 20, 20, 1, 30, 30, 1] }, { prediction: [10, 10, 1, 20, 20, 1, 30, 30, 1] }],
            done,
            (out) => {
                expect(out.errors).toEqual([]);
                expect(out.sent).toHaveLength(2);
                expect(helper.getNode("n1").skeleton).toEqual([]);
                expect(out.startupWarnings).toEqual([expect.stringMatching(/skeleton ignored .*\[2\]/)]);
                expect(out.warnings).toEqual([]);
            }
        );
    });

    it("segmentation [1,1,H,W] sigmoid mask: values above 0.5 are class 1", function (done) {
        collect(
            { mode: "segmentation", canvasWidth: 4, canvasHeight: 4 },
            [{ prediction: [0.9, 0.2, 0.7, 0.1], mlInference: { outputShape: [1, 1, 2, 2] } }],
            done,
            (out) => {
                expect(out.errors).toEqual([]);
                expect(out.sent[0].annotations.classesPresent).toEqual([1]);
                expect(out.sent[0].annotations.maskClassCounts["1"]).toBe(2);
            }
        );
    });

    it("segmentation [1,1,H,W] logits: values above 0 are class 1", function (done) {
        collect(
            { mode: "segmentation", canvasWidth: 4, canvasHeight: 4 },
            [{ prediction: [2.5, -3, 0.2, -0.1], mlInference: { outputShape: [1, 1, 2, 2] } }],
            done,
            (out) => {
                expect(out.sent[0].annotations.maskClassCounts["1"]).toBe(2);
            }
        );
    });

    it("draws on a legitimate interlaced PNG", function (done) {
        collect({ mode: "classification" }, [{ prediction: [2, 1], image: INTERLACED_3X3 }], done, (out) => {
            expect(out.errors).toEqual([]);
            expect(out.warnings).toEqual([]);
            expect([out.sent[0].annotations.width, out.sent[0].annotations.height]).toEqual([3, 3]);
        });
    });

    it("refuses an interlaced PNG whose data inflates far past its 8x8 header", function (done) {
        // Built first: the 32 MB it is deflated from must not count as the node's
        const bomb = interlacedBomb(32 * 1024 * 1024);
        const before = process.memoryUsage().arrayBuffers;
        collect({ mode: "classification" }, [{ prediction: [2, 1], image: bomb }], done, (out) => {
            expect(out.sent).toHaveLength(0);
            expect(out.errors).toEqual([
                expect.stringMatching(/inflates to more than the 271 bytes a 8x8 image holds/)
            ]);
            expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(16 * 1024 * 1024);
        });
    });

    it("warns (once) when the background image cannot be decoded instead of a silent blank canvas", function (done) {
        // A valid header with corrupt image data: the size guard passes it,
        // pngjs fails to decode it.
        const broken = Buffer.from(INTERLACED_3X3);
        broken.writeUInt32BE(0, 33); // IDAT length 0 -> no image data
        collect(
            { mode: "classification", canvasWidth: 20, canvasHeight: 10 },
            [
                { prediction: [2, 1], image: broken },
                { prediction: [2, 1], image: broken }
            ],
            done,
            (out) => {
                expect(out.errors).toEqual([]);
                expect(out.sent).toHaveLength(2);
                expect([out.sent[0].annotations.width, out.sent[0].annotations.height]).toEqual([20, 10]);
                expect(out.warnings).toEqual([
                    expect.stringMatching(/background image \(msg\.image\) could not be decoded/)
                ]);
            }
        );
    });

    it("warns when the background image is not a Buffer (e.g. a base64 string)", function (done) {
        collect(
            { mode: "classification", canvasWidth: 20, canvasHeight: 10 },
            [{ prediction: [2, 1], image: INTERLACED_3X3.toString("base64") }],
            done,
            (out) => {
                expect(out.sent).toHaveLength(1);
                expect(out.warnings).toEqual([expect.stringMatching(/is a string, expected a PNG Buffer/)]);
            }
        );
    });
});
