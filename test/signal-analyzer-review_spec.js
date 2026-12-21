/**
 * signal-analyzer: regression tests for review findings.
 *
 *  - the ISO evaluation band started at 10 Hz whatever the shaft speed, so a
 *    machine below 600 rpm had its 1X line discarded (zone A at 11 mm/s),
 *  - a frame payload cost O(frame · fftSize) once the buffer was full,
 *  - a persisted buffer longer than the current FFT size never shrank, and the
 *    transforms analysed its oldest samples.
 */
const { buildStubbedNode, feed, output, settle } = require("./stub-runtime");
const signalAnalyzerNode = require("../nodes/signal-analyzer.js");

function sine(n, fs, f, a, dc) {
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = (dc || 0) + a * Math.sin((2 * Math.PI * f * i) / fs);
    return out;
}

// 0.05 g at 5 Hz, as velocity RMS in mm/s: a / (2πf) / √2
const SLOW_VELOCITY = ((0.05 * 9.80665) / (2 * Math.PI * 5) / Math.SQRT2) * 1000;

describe("signal-analyzer review findings", () => {
    describe("ISO 20816 evaluation band follows the shaft speed", () => {
        function rate(shaftSpeed, frame, extra) {
            const stub = buildStubbedNode(
                signalAnalyzerNode,
                Object.assign(
                    {
                        mode: "vibration",
                        samplingRate: 2560,
                        vibInputUnit: "g",
                        iso10816Class: "group2_rigid",
                        shaftSpeed: shaftSpeed
                    },
                    extra
                )
            );
            const msg = output(feed(stub, { payload: frame }));
            return { stub, iso: msg.payload.iso20816 };
        }

        it("keeps the 1X line of a 300 rpm machine (2–1000 Hz band)", () => {
            const { iso, stub } = rate(300, sine(16384, 2560, 5, 0.05));
            expect(iso.conversion).toBe("spectral-integration");
            expect(iso.band).toEqual([2, 1000]);
            expect(iso.bandResolved).toBe(true);
            expect(iso.bandNote).toBeUndefined();
            // was 0.000 mm/s, zone A
            expect(iso.rmsVelocity).toBeCloseTo(SLOW_VELOCITY, 1);
            expect(iso.zone).toBe("D");
            expect(stub.warnings).toEqual([]);
        });

        it("takes the speed from msg.rpm as well", () => {
            const stub = buildStubbedNode(signalAnalyzerNode, {
                mode: "vibration",
                samplingRate: 2560,
                vibInputUnit: "g",
                iso10816Class: "group2_rigid"
            });
            const iso = output(feed(stub, { payload: sine(16384, 2560, 5, 0.05), rpm: 300 })).payload.iso20816;
            expect(iso.band).toEqual([2, 1000]);
            expect(iso.rmsVelocity).toBeCloseTo(SLOW_VELOCITY, 1);
        });

        it("keeps the 10 Hz edge at 600 rpm and above, and when the speed is unknown", () => {
            const frame = sine(16384, 2560, 5, 0.05);
            expect(rate(600, frame).iso.band).toEqual([10, 1000]);
            expect(rate(1800, frame).iso.band).toEqual([10, 1000]);
            const unknown = rate(0, frame).iso;
            expect(unknown.band).toEqual([10, 1000]);
            // a 5 Hz line is outside the 10 Hz band: unchanged behaviour
            expect(unknown.rmsVelocity).toBeLessThan(0.5);
        });

        it("flags a frame too short to resolve the 2 Hz band edge instead of reporting it silently", () => {
            // 512 samples at 2560 Hz = 5 Hz bins: the 2 Hz edge is not resolved
            const { iso, stub } = rate(300, sine(512, 2560, 5, 0.05));
            expect(iso.band[0]).toBe(2);
            expect(iso.bandResolved).toBe(false);
            expect(iso.bandNote).toMatch(/too coarse for the 2 Hz band edge/);
            expect(iso.bandNote).toMatch(/at least 2048 samples/);
            expect(stub.warnings.filter((w) => /band edge/.test(w)).length).toBe(1);
            // warned once, not per message
            feed(stub, { payload: sine(512, 2560, 5, 0.05) });
            expect(stub.warnings.filter((w) => /band edge/.test(w)).length).toBe(1);
        });

        it("notes that a machine below 120 rpm is outside the standard's scope", () => {
            const { iso } = rate(60, sine(16384, 2560, 1, 0.05));
            expect(iso.band).toEqual([2, 1000]);
            expect(iso.bandNote).toMatch(/below the 120 r\/min/);
        });
    });

    describe("frame payloads", () => {
        it("buffers a frame in time linear in frame + FFT size", () => {
            const n = 262144;
            const stub = buildStubbedNode(signalAnalyzerNode, { mode: "fft", fftSize: n, samplingRate: 25600 });
            const frame = sine(n, 25600, 1000, 1);
            feed(stub, { payload: frame });
            const t0 = Date.now();
            const second = output(feed(stub, { payload: frame }));
            const elapsed = Date.now() - t0;
            expect(second.dominantFrequency).toBeCloseTo(1000, 0);
            // was ~12 s per message (one Array.shift per sample on a full buffer)
            expect(elapsed).toBeLessThan(4000);
        });

        it("keeps the newest FFT-size samples, in order, across frames", () => {
            const stub = buildStubbedNode(signalAnalyzerNode, { mode: "fft", fftSize: 256, samplingRate: 1000 });
            const a = Array.from({ length: 200 }, (_, i) => i);
            const b = Array.from({ length: 100 }, (_, i) => 1000 + i);
            const c = Array.from({ length: 600 }, (_, i) => 5000 + i);
            feed(stub, { payload: a });
            feed(stub, { payload: b });
            expect(stub.node.buffer).toEqual(a.concat(b).slice(-256));
            feed(stub, { payload: c });
            expect(stub.node.buffer).toEqual(c.slice(-256));
        });
    });

    describe("persisted buffer longer than the current size", () => {
        it("is cut to the newest FFT-size samples on restore and analyses fresh data", async () => {
            const old = new Array(4096).fill(0);
            const stub = buildStubbedNode(
                signalAnalyzerNode,
                { mode: "fft", fftSize: 256, samplingRate: 1000, persistState: true, overlapPercent: 0 },
                {
                    signalAnalyzerState: {
                        version: 2,
                        groups: { "": { buffer: old, timestamps: [], sampleCount: 0, lastProcessedIndex: 0 } }
                    }
                }
            );
            await settle();
            expect(stub.node.buffer.length).toBe(256);
            const sig = sine(2000, 1000, 125, 1);
            let last = null;
            sig.forEach((v) => {
                const m = output(feed(stub, { payload: v }));
                if (m) last = m;
            });
            // was: buffer still 4096 long, oldest 256 (zeros) analysed, no peak
            expect(stub.node.buffer.length).toBe(256);
            expect(last.dominantFrequency).toBeCloseTo(125, 0);
        });

        it("is cut to the window size in vibration mode", async () => {
            const old = Array.from({ length: 1000 }, (_, i) => i);
            const stub = buildStubbedNode(
                signalAnalyzerNode,
                { mode: "vibration", windowSize: 50, persistState: true },
                {
                    signalAnalyzerState: {
                        version: 2,
                        groups: { "": { buffer: old, timestamps: [], sampleCount: 0, lastProcessedIndex: 0 } }
                    }
                }
            );
            await settle();
            expect(stub.node.buffer).toEqual(old.slice(-50));
        });
    });
});
