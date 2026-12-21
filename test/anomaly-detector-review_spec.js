/**
 * anomaly-detector: regressions from the post-v0.4.2 statistics review.
 *
 * Driven through the synchronous stub runtime (test/stub-runtime.js). All
 * data is deterministic (seeded generator or closed-form series).
 */

"use strict";

const anomalyDetectorNode = require("../nodes/anomaly-detector.js");
const { buildStubbedNode, feed, output, closeNode, settle, seededRandom } = require("./stub-runtime");

function build(config, seeded) {
    return buildStubbedNode(anomalyDetectorNode, Object.assign({ id: "n1", hysteresisEnabled: false }, config), seeded);
}

function port(r) {
    return r.out2 ? 2 : r.out1 ? 1 : 0;
}

describe("threshold warning bands (#1)", () => {
    it("sizes the band from the range when both limits are set: 220..240 at 10 % warns below 222 / above 238", () => {
        const t = build({ method: "threshold", minThreshold: "220", maxThreshold: "240", warningMargin: 10 });
        const at = (v) => output(feed(t, { payload: v }));
        expect(at(230).severity).toBe("normal");
        expect(at(223).severity).toBe("normal");
        expect(at(237).severity).toBe("normal");
        expect(at(221).severity).toBe("warning");
        expect(at(221).reason).toBe("Approaching minimum");
        expect(at(239).severity).toBe("warning");
        expect(at(239).reason).toBe("Approaching maximum");
        expect(at(241).severity).toBe("critical");
    });

    it("keeps a narrow range usable (20..24): the middle is normal", () => {
        const t = build({ method: "threshold", minThreshold: "20", maxThreshold: "24", warningMargin: 10 });
        expect(output(feed(t, { payload: 22 })).severity).toBe("normal");
        expect(output(feed(t, { payload: 20.2 })).severity).toBe("warning");
        expect(output(feed(t, { payload: 23.8 })).severity).toBe("warning");
    });

    it("never lets the two bands overlap, even at a 100 % margin", () => {
        const t = build({ method: "threshold", minThreshold: "0", maxThreshold: "10", warningMargin: 100 });
        const r = output(feed(t, { payload: 2 }));
        expect(r.severity).toBe("warning");
        expect(r.reason).toBe("Approaching minimum");
        expect(output(feed(t, { payload: 8 })).reason).toBe("Approaching maximum");
    });

    it("with a single limit keeps the magnitude band inside it", () => {
        const t = build({ method: "threshold", maxThreshold: "50", warningMargin: 10 });
        expect(output(feed(t, { payload: 44 })).severity).toBe("normal");
        expect(output(feed(t, { payload: 46 })).severity).toBe("warning");
        expect(output(feed(t, { payload: 51 })).severity).toBe("critical");
    });
});

describe("restored windows are cut to the current windowSize (#4)", () => {
    it("trims the single-value buffer and keeps the moments in step with it", async () => {
        const a = build({ method: "zscore", windowSize: 100, persistState: true });
        await settle();
        for (let i = 0; i < 100; i++) feed(a, { payload: i });
        await closeNode(a.node);

        const b = build(
            { method: "zscore", windowSize: 10, persistState: true },
            { anomalyDetectorState: a.store.anomalyDetectorState }
        );
        await settle();
        expect(b.node.dataBuffer.length).toBe(10);
        expect(b.node.dataBuffer.map((d) => d.value)).toEqual([90, 91, 92, 93, 94, 95, 96, 97, 98, 99]);
        expect(b.node.running.count()).toBe(10);
        expect(b.node.running.mean()).toBeCloseTo(94.5, 12);
        for (let i = 0; i < 50; i++) feed(b, { payload: 100 + i });
        expect(b.node.dataBuffer.length).toBe(10);
    });

    it("trims parked group states too, and keeps the most recently used ones when the limit shrank (#18)", async () => {
        const cfg = { method: "zscore", windowSize: 50, persistState: true, groupBy: "topic", maxGroups: 10 };
        const a = build(cfg);
        await settle();
        // Devices d0..d5 used in that order; d5 is active at save time.
        for (let d = 0; d < 6; d++) for (let i = 0; i < 30; i++) feed(a, { topic: "d" + d, payload: i });
        await closeNode(a.node);

        const b = build(Object.assign({}, cfg, { windowSize: 5, maxGroups: 3 }), {
            anomalyDetectorState: a.store.anomalyDetectorState
        });
        await settle();
        expect(b.node.activeGroup).toBe("d5");
        // room for 2 parked: the two most recently used (d3, d4), not d0 / d1.
        const groupsOf = (keys) => keys.map((k) => k.split("\u001f")[0]);
        expect(groupsOf(Array.from(b.node.regimes.keys()))).toEqual(["d3", "d4"]);
        b.node.regimes.forEach((bundle) => {
            expect(bundle.dataBuffer.length).toBe(5);
            expect(bundle.running.count()).toBe(5);
        });
        expect(b.node.dataBuffer.length).toBe(5);
    });
});

describe("a glitch leaving the window does not corrupt the running moments (#5)", () => {
    function run(payloadOf) {
        const t = build({ method: "zscore", windowSize: 100 });
        const r = seededRandom(7);
        const mismatches = [];
        for (let i = 0; i < 400; i++) {
            const v = i === 250 ? 4294967295 : 50 + r.gauss();
            const res = output(feed(t, { payload: payloadOf(v) }));
            if (i > 351) {
                const moments = payloadOf === Number ? t.node.running : t.node.sensorMoments.s.running;
                const window = payloadOf === Number ? t.node.windowValues : t.node.sensorBuffers.s;
                const mean = window.reduce((a, b) => a + b, 0) / window.length;
                const sd = Math.sqrt(window.reduce((a, b) => a + (b - mean) * (b - mean), 0) / window.length);
                if (Math.abs(moments.mean() - mean) > 1e-6 || Math.abs(moments.stdDev() - sd) > 1e-6) {
                    mismatches.push({ i, mean: moments.mean(), sd: moments.stdDev(), res });
                }
            }
        }
        return mismatches;
    }

    it("single-value path", () => {
        expect(run(Number)).toEqual([]);
    });

    it("multi-sensor path", () => {
        expect(run((v) => ({ s: v }))).toEqual([]);
    });
});

describe("multi-sensor and batch parsing (#6)", () => {
    it("skips timestamps, unit strings, arrays and ids instead of making sensors of them", () => {
        const t = build({ method: "zscore" });
        const r = output(
            feed(t, { payload: { temp: 21.5, ts: "2024-05-01T12:00:00Z", unit: "65 °C", arr: [7, 8], id: "123abc" } })
        );
        expect(Object.keys(r.payload)).toEqual(["temp"]);
        expect(r.skippedSensors.map((s) => s.name).sort()).toEqual(["arr", "id", "ts", "unit"]);
        expect(Object.keys(t.node.sensorBuffers)).toEqual(["temp"]);
        // one-time warning for the fields older releases read as numbers
        expect(t.warnings.some((w) => /ts/.test(w) && /unit/.test(w) && /id/.test(w))).toBe(true);
    });

    it("rejects a Buffer / typed-array payload with a warning", () => {
        const t = build({ method: "zscore" });
        const r = feed(t, { payload: Buffer.from("21.5") });
        expect(r.all).toEqual([]);
        expect(t.warnings.some((w) => /Buffer/.test(w))).toBe(true);
        expect(Object.keys(t.node.sensorBuffers)).toEqual([]);
        feed(t, { payload: new Float32Array([1, 2]) });
        expect(Object.keys(t.node.sensorBuffers)).toEqual([]);
    });

    it("batch mode does not read '123abc' or a date string as a value", () => {
        const t = build({ method: "zscore" });
        const r = output(feed(t, { payload: [1, 2, "123abc", "2024-05-01T12:00:00Z", 3], batch: true }));
        expect(r.payload.results.map((x) => x.value)).toEqual([1, 2, 3]);
    });
});

describe("Persist State covers object payloads (#7)", () => {
    it("saves and restores every sensor window, EMA and hysteresis state", async () => {
        const cfg = { method: "zscore", windowSize: 50, persistState: true };
        const a = build(cfg);
        await settle();
        for (let i = 0; i < 60; i++) feed(a, { payload: { temp: 50 + Math.sin(i), vib: 2 + Math.cos(i) } });
        await closeNode(a.node);
        const blob = a.store.anomalyDetectorState;
        expect(blob.sensors.temp.buffer.length).toBe(50);

        const b = build(cfg, { anomalyDetectorState: blob });
        await settle();
        expect(b.node.sensorBuffers.temp.length).toBe(50);
        expect(b.node.sensorMoments.temp.running.count()).toBe(50);
        const r = output(feed(b, { payload: { temp: 500, vib: 2 } }));
        expect(r.payload.temp.severity).toBe("critical");
        expect(r.payload.temp.bufferSize).toBe(50);
    });

    it("saves periodically from the multi-sensor path, and trims on restore", async () => {
        const a = build({ method: "ema", windowSize: 40, persistState: true });
        await settle();
        for (let i = 0; i < 40; i++) feed(a, { payload: { s: 10 + (i % 3) } });
        await a.node.stateManager.save();
        const blob = a.store.anomalyDetectorState;
        expect(blob.sensors.s.buffer.length).toBe(40);
        expect(Number.isFinite(blob.sensors.s.ema)).toBe(true);

        const b = build({ method: "ema", windowSize: 8, persistState: true }, { anomalyDetectorState: blob });
        await settle();
        expect(b.node.sensorBuffers.s.length).toBe(8);
        expect(b.node.sensorEma.s).toBeCloseTo(blob.sensors.s.ema, 12);
    });

    it("restores parked groups' sensor state", async () => {
        const cfg = { method: "zscore", windowSize: 20, persistState: true, groupBy: "topic" };
        const a = build(cfg);
        await settle();
        for (let i = 0; i < 20; i++) {
            feed(a, { topic: "A", payload: { t: 10 + (i % 2) } });
            feed(a, { topic: "B", payload: { t: 100 + (i % 2) } });
        }
        await closeNode(a.node);
        const b = build(cfg, { anomalyDetectorState: a.store.anomalyDetectorState });
        await settle();
        const r = output(feed(b, { topic: "A", payload: { t: 100 } }));
        expect(r.payload.t.bufferSize).toBe(20);
        expect(r.payload.t.severity).toBe("critical");
    });
});

describe("adaptive thresholds (#8)", () => {
    function trained(method, extra) {
        const t = build(Object.assign({ method, adaptiveEnabled: true }, extra));
        // As learned from feedback: loosen by the +50 % cap
        t.node.adaptiveState.currentThresholdAdjustment = 0.5;
        return t;
    }

    it("scales the IQR multiplier the method uses and reports it", () => {
        const t = trained("iqr");
        let r;
        for (let i = 0; i < 20; i++) r = output(feed(t, { payload: 50 + (i % 5) }));
        expect(r.adaptive.adjustedThreshold).toBeCloseTo(1.5 * 1.5, 9);
        // 2.0 × IQR past Q3 trips the default 1.5 but not the adapted 2.25
        const q = r;
        const probe = q.q3 + 2.0 * q.iqr;
        expect(output(feed(t, { payload: probe })).severity).not.toBe("critical");
    });

    it("scales the moving-average σ threshold", () => {
        const t = trained("moving-average", { maThreshold: 2, maWarning: 1.5 });
        let r;
        for (let i = 0; i < 20; i++) r = output(feed(t, { payload: 50 + (i % 2) }));
        expect(r.adaptive.adjustedThreshold).toBeCloseTo(3, 9);
        // 2.5 σ off the MA: critical at 2, not at the adapted 3
        const probe = r.movingAverage + 2.5 * r.stdDev;
        const s = output(feed(t, { payload: probe }));
        expect(s.severity).not.toBe("critical");
    });

    it("reports no adjustment for methods without an adjustable threshold", () => {
        const t = trained("threshold", { maxThreshold: "50" });
        const r = output(feed(t, { payload: 10 }));
        expect(r.adaptive.adjustable).toBe(false);
        expect(r.adaptive.adjustedThreshold).toBeUndefined();
        expect(r.adaptive.thresholdAdjustment).toBeUndefined();
    });

    it("does not consume msg.feedback when adaptive mode is off", () => {
        const t = build({ method: "zscore" });
        const r = feed(t, { payload: 42, feedback: "operator note" });
        expect(t.node.dataBuffer.length).toBe(1);
        expect(output(r).topic).not.toBe("adaptive-feedback");
    });

    it("the feedback confirmation keeps the inbound properties and honours outputTopic (#16)", () => {
        const t = build({ method: "zscore", adaptiveEnabled: true, outputTopic: "alarms" });
        const r = output(feed(t, { feedback: { predictedAnomaly: true, wasAnomaly: true }, correlationId: "c1" }));
        expect(r.topic).toBe("alarms");
        expect(r.correlationId).toBe("c1");
        expect(r.payload.feedbackCount).toBe(1);
    });
});

describe("threshold scores from the first sample (#9)", () => {
    it("flags the very first reading, and the first of every group", () => {
        const t = build({ method: "threshold", maxThreshold: "50", groupBy: "topic" });
        for (const dev of ["a", "b"]) {
            const r = feed(t, { topic: dev, payload: 999 });
            expect(port(r)).toBe(2);
            expect(output(r).severity).toBe("critical");
        }
        feed(t, { reset: true });
        expect(port(feed(t, { topic: "a", payload: 999 }))).toBe(2);
    });

    it("multi-sensor threshold scores the first reading of a sensor", () => {
        const t = build({ method: "threshold", maxThreshold: "50" });
        const r = feed(t, { payload: { s: 999 } });
        expect(port(r)).toBe(2);
        expect(output(r).payload.s.severity).toBe("critical");
    });
});

describe("percentile warm-up (#10)", () => {
    it("does not flag the 2nd sample after deploy, and scores against the window before the sample", () => {
        let flagged = 0;
        for (let seed = 1; seed <= 50; seed++) {
            const t = build({ method: "percentile", windowSize: 100 });
            const r = seededRandom(seed);
            feed(t, { payload: 50 + r.gauss() });
            if (port(feed(t, { payload: 50 + r.gauss() })) === 2) flagged++;
        }
        expect(flagged).toBe(0);

        const t = build({ method: "percentile", windowSize: 100 });
        // Warm-up: the first 10 samples build the baseline, passed through unscored
        for (let i = 0; i < 9; i++) expect(output(feed(t, { payload: 50 + i })).severity).toBeUndefined();
        expect(output(feed(t, { payload: 50 })).severity).toBeUndefined();
        // now scored against [50..58, 50]: a far value is out of bounds
        expect(output(feed(t, { payload: 500 })).severity).toBe("critical");
    });
});

describe("severity follows the hysteresis routing in the single-value path (#11)", () => {
    function base(t) {
        for (let i = 0; i < 30; i++) feed(t, { payload: 50 + (i % 2) });
    }

    it("a sample held by the exit deadband is a 'warning' on output 2", () => {
        const t = build({ method: "zscore", hysteresisEnabled: true, consecutiveCount: 1, hysteresisPercent: 100 });
        base(t);
        expect(port(feed(t, { payload: 500 }))).toBe(2);
        const held = feed(t, { payload: 50 });
        expect(port(held)).toBe(2);
        expect(output(held).isAnomaly).toBe(true);
        expect(output(held).rawAnomaly).toBe(false);
        expect(output(held).severity).toBe("warning");
    });

    it("a raw anomaly suppressed by consecutiveCount is 'normal' on output 1", () => {
        const t = build({ method: "zscore", hysteresisEnabled: true, consecutiveCount: 3 });
        base(t);
        const r = feed(t, { payload: 500 });
        expect(port(r)).toBe(1);
        expect(output(r).rawAnomaly).toBe(true);
        expect(output(r).severity).toBe("normal");
    });
});

describe("batch mode checkbox (#12, #16)", () => {
    it("accepts the documented [{value, timestamp}] form without msg.batch, carries properties and outputTopic", () => {
        const t = build({ method: "zscore", batchMode: true, outputTopic: "alarms" });
        const r = output(
            feed(t, {
                payload: [
                    { value: 1.2, timestamp: 1 },
                    { value: 3.4, timestamp: 2 },
                    { value: 5.6, timestamp: 3 }
                ],
                correlationId: "abc"
            })
        );
        expect(r.payload.batchMode).toBe(true);
        expect(r.payload.results).toHaveLength(3);
        expect(r.topic).toBe("alarms");
        expect(r.correlationId).toBe("abc");
    });

    it("leaves the multi-sensor array form [{name, value}] alone", () => {
        const t = build({ method: "zscore", batchMode: true });
        const r = output(
            feed(t, {
                payload: [
                    { name: "a", value: 1 },
                    { name: "b", value: 2 }
                ]
            })
        );
        expect(r.payload.batchMode).toBeUndefined();
        expect(Object.keys(r.payload)).toEqual(["a", "b"]);
    });
});

describe("maxGroups without regimes (#13)", () => {
    it("keeps maxGroups device states, not maxGroups × maxRegimes", () => {
        const t = build({ method: "zscore", groupBy: "topic", maxGroups: 3 });
        for (let d = 0; d < 10; d++) feed(t, { topic: "dev" + d, payload: 1 });
        expect(t.node.regimes.size + 1).toBe(3);
    });

    it("still multiplies when a regime property is configured", () => {
        const t = build({ method: "zscore", groupBy: "topic", maxGroups: 2, regimeProperty: "mode", maxRegimes: 2 });
        for (let d = 0; d < 3; d++) for (const m of ["x", "y"]) feed(t, { topic: "d" + d, mode: m, payload: 1 });
        expect(t.node.regimes.size + 1).toBe(4);
    });
});

describe("percentage mode with a zero baseline (#15)", () => {
    it.each([
        ["ema", { emaMethod: "percentage", emaThreshold: 20, emaWarning: 10 }],
        ["moving-average", { maMethod: "percentage", maThreshold: 20, maWarning: 10 }]
    ])("%s: 20 × 0 then 1000 is critical, 0 stays normal", (method, extra) => {
        const t = build(Object.assign({ method }, extra));
        for (let i = 0; i < 20; i++) feed(t, { payload: 0 });
        expect(output(feed(t, { payload: 0 })).severity).toBe("normal");
        const r = feed(t, { payload: 1000 });
        expect(port(r)).toBe(2);
        expect(output(r).severity).toBe("critical");
    });
});

describe("optional limits go through the config validator (#17)", () => {
    it("treats an unparseable limit as 'no limit' with a warning, and empty as no limit silently", () => {
        const t = build({ method: "threshold", minThreshold: "", maxThreshold: "abc", cusumTarget: "x" });
        expect(t.node.minThreshold).toBeNull();
        expect(t.node.maxThreshold).toBeNull();
        expect(t.node.cusumTarget).toBeNull();
        expect(t.warnings.some((w) => /maxThreshold/.test(w))).toBe(true);
        expect(t.warnings.some((w) => /cusumTarget/.test(w))).toBe(true);
        expect(t.warnings.some((w) => /minThreshold/.test(w))).toBe(false);
    });

    it("parses numeric strings, including negative ones", () => {
        const t = build({ method: "threshold", minThreshold: "-5.5", maxThreshold: "40", cusumTarget: "0" });
        expect(t.node.minThreshold).toBe(-5.5);
        expect(t.node.maxThreshold).toBe(40);
        expect(t.node.cusumTarget).toBe(0);
    });
});
