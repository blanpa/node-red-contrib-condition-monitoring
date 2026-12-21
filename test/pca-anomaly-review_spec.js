/**
 * pca-anomaly: regressions from the statistics review — SPE limit
 * calibration, flat training baselines, and restored windows.
 * Seeded data only (deterministic).
 */
const pcaAnomalyNode = require("../nodes/pca-anomaly.js");
const { buildStubbedNode, feed, output, closeNode, settle, seededRandom } = require("./stub-runtime");

function build(config, seeded) {
    return buildStubbedNode(pcaAnomalyNode, Object.assign({ id: "n1", method: "combined" }, config), seeded);
}

// p channels driven by three latent factors plus independent sensor noise
function plantRow(rng, p, noise) {
    const f = [rng.gauss(), rng.gauss(), rng.gauss()];
    const x = [];
    for (let j = 0; j < p; j++) {
        x.push(f[j % 3] * (1 + (j % 5) / 5) + 0.5 * f[(j + 1) % 3] + noise * rng.gauss());
    }
    return x;
}

function alarmRates(stub, rng, p, noise, warm, count) {
    for (let i = 0; i < warm; i++) feed(stub, { payload: plantRow(rng, p, noise) });
    let spe = 0;
    let t2 = 0;
    for (let i = 0; i < count; i++) {
        const o = output(feed(stub, { payload: plantRow(rng, p, noise) }));
        if (o.pca.speAnomaly) spe++;
        if (o.pca.t2Anomaly) t2++;
    }
    return { spe: spe / count, t2: t2 / count };
}

describe("pca-anomaly SPE limit calibration", function () {
    it("keeps SPE false alarms near nominal with 30 sensors on a 100-sample window", function () {
        // Before: ~10 % of healthy samples raised an SPE alarm (nominal 0.13 %)
        const stub = build({ windowSize: 100 });
        const rates = alarmRates(stub, seededRandom(585), 30, 0.6, 200, 3000);
        expect(rates.spe).toBeLessThan(0.006);
        expect(rates.t2).toBeLessThan(0.006);
        expect(stub.node.groups.get("").speScale).toBeGreaterThan(1);
    });

    it("lets the window fill with more sensors than first-fit samples (50 sensors, window 100)", function () {
        // Before: the half-window fit flagged 99.8 % and the buffer locked at 54
        const stub = build({ windowSize: 100 });
        const rates = alarmRates(stub, seededRandom(7), 50, 0.6, 300, 1000);
        expect(stub.node.groups.get("").dataBuffer.length).toBe(100);
        expect(rates.spe).toBeLessThan(0.01);
    });

    it("still catches a broken correlation structure", function () {
        const stub = build({ windowSize: 100 });
        const rng = seededRandom(9);
        for (let i = 0; i < 300; i++) feed(stub, { payload: plantRow(rng, 12, 0.2) });
        let detected = 0;
        for (let i = 0; i < 50; i++) {
            const x = plantRow(rng, 12, 0.2);
            x[0] += 5 * 0.2 * 5; // sensor 0 leaves its relationship by 25 noise σ
            const o = output(feed(stub, { payload: x }));
            if (o.isAnomaly && o.pca.speAnomaly) detected++;
        }
        expect(detected).toBe(50);
    });

    it("keeps the calibrated SPE limit across a restart", async function () {
        const first = build({ windowSize: 100, persistState: true });
        await settle();
        const rng = seededRandom(31);
        for (let i = 0; i < 150; i++) feed(first, { payload: plantRow(rng, 20, 0.6) });
        const probe = plantRow(seededRandom(99), 20, 0.6);
        const before = output(feed(first, { payload: probe }));
        await closeNode(first.node);

        expect(first.store.pcaAnomalyState.groups[""].speScale).toBeGreaterThan(1);
        const second = build({ windowSize: 100, persistState: true }, first.store);
        await settle();
        const after = output(feed(second, { payload: probe }));
        expect(after.pca.speThreshold).toBeCloseTo(before.pca.speThreshold, 8);
        await closeNode(second.node);
    });
});

describe("pca-anomaly flat training baseline", function () {
    it("flags a departure from channels that were all constant during training", function () {
        const stub = build({ windowSize: 100 });
        for (let i = 0; i < 60; i++) feed(stub, { payload: { temp: 20, vib: 0, rpm: 0 } });

        const r = feed(stub, { payload: { temp: 95, vib: 12, rpm: 3000 } });
        expect(r.out2).toBeDefined();
        expect(r.out2.isAnomaly).toBe(true);
        expect(r.out2.pca.speAnomaly).toBe(true);
        expect(r.out2.pca.nComponents).toBe(0);
        expect(Number.isFinite(r.out2.pca.explainedVariance)).toBe(true);
        expect(r.out2.topContributor).toBe("rpm");

        const same = feed(stub, { payload: { temp: 20, vib: 0, rpm: 0 } });
        expect(same.out1).toBeDefined();
        expect(same.out1.isAnomaly).toBe(false);
        expect(same.out1.pca.explainedVariance).toBe(1);
    });

    it("flags a departure of one constant channel among varying ones", function () {
        const stub = build({ windowSize: 60 });
        const rng = seededRandom(4);
        for (let i = 0; i < 80; i++) {
            const x = rng.gauss();
            feed(stub, { payload: { a: x, b: x + 0.3 * rng.gauss(), flat: 5 } });
        }
        const normal = output(feed(stub, { payload: { a: 0.1, b: 0.15, flat: 5 } }));
        expect(normal.isAnomaly).toBe(false);
        const moved = output(feed(stub, { payload: { a: 0.1, b: 0.15, flat: 6 } }));
        expect(moved.isAnomaly).toBe(true);
        expect(moved.topContributor).toBe("flat");
        expect(Number.isFinite(moved.pca.explainedVariance)).toBe(true);
    });
});

describe("pca-anomaly restored window size", function () {
    it("cuts a restored window to a reduced windowSize", async function () {
        const first = build({ windowSize: 100, persistState: true });
        await settle();
        const rng = seededRandom(12);
        for (let i = 0; i < 150; i++) feed(first, { payload: plantRow(rng, 4, 0.3) });
        await closeNode(first.node);
        expect(first.store.pcaAnomalyState.groups[""].dataBuffer.length).toBe(100);

        const second = build({ windowSize: 10, persistState: true }, first.store);
        await settle();
        expect(second.node.groups.get("").dataBuffer.length).toBe(10);
        for (let i = 0; i < 50; i++) feed(second, { payload: plantRow(rng, 4, 0.3) });
        expect(second.node.groups.get("").dataBuffer.length).toBeLessThanOrEqual(10);
        await closeNode(second.node);
    });
});
