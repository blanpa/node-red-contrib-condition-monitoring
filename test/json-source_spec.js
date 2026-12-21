const helper = require("node-red-node-test-helper");
const jsNode = require("../nodes/json-source.js");

helper.init(require.resolve("node-red"));

describe("json-source Node", function () {
    beforeEach(function (done) {
        helper.startServer(done);
    });
    afterEach(function (done) {
        helper.unload().then(function () {
            helper.stopServer(done);
        });
    });

    it("should be loaded", function (done) {
        helper.load(jsNode, [{ id: "n1", type: "json-source", name: "js" }], function () {
            try {
                expect(helper.getNode("n1").name).toBe("js");
                done();
            } catch (e) {
                done(e);
            }
        });
    });

    it("emits a JSON record with simulated numeric + constant fields", function (done) {
        const flow = [
            {
                id: "n1",
                type: "json-source",
                seed: 7,
                fields: '{"temperature":{"mean":60,"noise":2},"pressure":{"mean":4.5,"noise":0.15},"asset":"pump-01"}',
                wires: [["n2"]]
            },
            { id: "n2", type: "helper" }
        ];
        helper.load(jsNode, flow, function () {
            const n2 = helper.getNode("n2"),
                n1 = helper.getNode("n1");
            n2.on("input", function (msg) {
                try {
                    expect(typeof msg.payload).toBe("object");
                    expect(typeof msg.payload.temperature).toBe("number");
                    expect(msg.payload.temperature).toBeGreaterThan(45); // mean 60 ± noise
                    expect(msg.payload.temperature).toBeLessThan(75);
                    expect(typeof msg.payload.pressure).toBe("number");
                    expect(msg.payload.asset).toBe("pump-01"); // constant passes through
                    done();
                } catch (e) {
                    done(e);
                }
            });
            n1.receive({ payload: "tick" });
        });
    });

    it("is deterministic for a given seed", function (done) {
        const mk = (id) => ({
            id: id,
            type: "json-source",
            seed: 42,
            fields: '{"x":{"mean":10,"noise":3}}',
            wires: [["c"]]
        });
        const flow = [mk("a"), mk("b"), { id: "c", type: "helper" }];
        helper.load(jsNode, flow, function () {
            const c = helper.getNode("c");
            const vals = [];
            c.on("input", function (msg) {
                vals.push(msg.payload.x);
                if (vals.length === 2) {
                    try {
                        expect(vals[0]).toBe(vals[1]);
                        done();
                    } catch (e) {
                        done(e);
                    }
                }
            });
            helper.getNode("a").receive({ payload: "tick" });
            helper.getNode("b").receive({ payload: "tick" });
        });
    });

    it("injects an anomaly when anomalyChance is 1", function (done) {
        const flow = [
            {
                id: "n1",
                type: "json-source",
                seed: 3,
                anomalyChance: 1,
                anomalyMag: 8,
                fields: '{"v":{"mean":2,"noise":0.3}}',
                wires: [["n2"]]
            },
            { id: "n2", type: "helper" }
        ];
        helper.load(jsNode, flow, function () {
            const n2 = helper.getNode("n2"),
                n1 = helper.getNode("n1");
            n2.on("input", function (msg) {
                try {
                    expect(msg.anomalyInjected).toBe("v");
                    done();
                } catch (e) {
                    done(e);
                }
            });
            n1.receive({ payload: "tick" });
        });
    });
});

describe("json-source hardening", function () {
    beforeEach(function (done) {
        helper.startServer(done);
    });
    afterEach(function (done) {
        helper.unload().then(function () {
            helper.stopServer(done);
        });
    });

    it("ignores non-numeric min/max instead of emitting NaN", function (done) {
        const flow = [
            {
                id: "n1",
                type: "json-source",
                seed: 1,
                fields: '{"t":{"mean":60,"noise":0,"min":"abc","max":"zzz"},"p":{"mean":60,"noise":0,"max":"10"}}',
                wires: [["n2"]]
            },
            { id: "n2", type: "helper" }
        ];
        helper.load(jsNode, flow, function () {
            helper.getNode("n2").on("input", function (m) {
                try {
                    expect(m.payload.t).toBe(60);
                    expect(m.payload.p).toBe(10); // numeric string bound still applies
                    done();
                } catch (e) {
                    done(e);
                }
            });
            helper.getNode("n1").receive({ payload: 1 });
        });
    });

    it("shows a stopped status after 'stop' and clears the timer", function (done) {
        const flow = [{ id: "n1", type: "json-source", intervalMs: 50, wires: [[]] }];
        helper.load(jsNode, flow, function () {
            const n1 = helper.getNode("n1");
            const statuses = [];
            n1.status = (s) => statuses.push(s);
            n1.receive({ payload: "start" });
            setTimeout(function () {
                n1.receive({ payload: "stop" });
                try {
                    expect(n1.timer).toBeNull();
                    const last = statuses[statuses.length - 1];
                    expect(last.shape).toBe("ring");
                    expect(last.text).toMatch(/^stopped/);
                    done();
                } catch (e) {
                    done(e);
                }
            }, 130);
        });
    });
});

describe("json-source review fixes", function () {
    const { buildStubbedNode, feed } = require("./stub-runtime");

    it("passes an array constant (and other non-spec values) through unchanged", function () {
        const stub = buildStubbedNode(jsNode, {
            seed: "42",
            anomalyChance: 0,
            fields: JSON.stringify({
                a: { mean: 5, noise: 0 },
                tags: ["x", "y"],
                flag: true,
                none: null,
                meta: { unit: "C", site: "B2" },
                rpm: 1500,
                asset: "pump-01"
            })
        });
        const out = feed(stub, { payload: "tick" }).out1;
        expect(out.payload).toEqual({
            a: 5,
            tags: ["x", "y"],
            flag: true,
            none: null,
            meta: { unit: "C", site: "B2" },
            rpm: 1500,
            asset: "pump-01"
        });
        // Each record gets its own copy: mutating one does not leak into the next.
        out.payload.tags.push("z");
        expect(feed(stub, { payload: "tick" }).out1.payload.tags).toEqual(["x", "y"]);
    });

    it("an object with any spec key is still simulated (min/max only = mean 0 clamped)", function () {
        const stub = buildStubbedNode(jsNode, {
            seed: "1",
            anomalyChance: 0,
            fields: JSON.stringify({ lo: { min: 3 }, n: { noise: 0, trend: 1 } })
        });
        feed(stub, { payload: "tick" });
        const out = feed(stub, { payload: "tick" }).out1;
        expect(out.payload).toEqual({ lo: 3, n: 2 });
    });

    it("spikes are added after the min/max clamp and may leave that range (documented)", function () {
        // noise 0.2, spike 6 sigma => +-1.2 on top of a value clamped to [0, 1].
        const stub = buildStubbedNode(jsNode, {
            seed: "1",
            anomalyChance: 1,
            anomalyMag: 6,
            fields: JSON.stringify({ p: { mean: 0.5, noise: 0.2, min: 0, max: 1 } })
        });
        const values = [];
        for (let i = 0; i < 6; i++) values.push(feed(stub, { payload: "tick" }).out1.payload.p);
        // Every record carries a spike of exactly 1.2 relative to a clamped base.
        expect(values.some((v) => v < 0 || v > 1)).toBe(true);
        for (const v of values) {
            const base = v > 0.5 ? v - 1.2 : v + 1.2;
            expect(base).toBeGreaterThanOrEqual(-1e-9);
            expect(base).toBeLessThanOrEqual(1 + 1e-9);
        }
        const html = require("fs").readFileSync(require("path").join(__dirname, "../nodes/json-source.html"), "utf8");
        expect(html).toMatch(/added after that clamp, so it can\s+land outside min\/max/);
    });
});
