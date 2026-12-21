"use strict";

/**
 * Regression tests for the training-data-collector review findings: streaming
 * mode writing batch exports, maxFiles deleting the export just written, the
 * test split catching the leftovers, label leakage into auto-detected
 * features, an `undefined` array element throwing, exports in an outputPath
 * sub-directory invisible to the admin routes, and the hidden Window Overlap.
 */

const helper = require("node-red-node-test-helper");
const collectorNode = require("../nodes/training-data-collector.js");
const fs = require("fs");
const path = require("path");
const os = require("os");

helper.init(require.resolve("node-red"));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe("training-data-collector review fixes", () => {
    let userDir;
    let dataDir;

    beforeEach((done) => {
        userDir = fs.mkdtempSync(path.join(os.tmpdir(), "tdc-review-"));
        dataDir = path.join(userDir, "training-data");
        helper.startServer(done);
    });

    afterEach((done) => {
        helper.unload().then(() => {
            helper.stopServer(() => {
                fs.rmSync(userDir, { recursive: true, force: true });
                done();
            });
        });
    });

    function load(cfg) {
        const flow = [
            Object.assign(
                {
                    id: "n1",
                    type: "training-data-collector",
                    datasetName: "ds",
                    mode: "batch",
                    autoSave: false,
                    bufferSize: 100,
                    flushOnDeploy: false,
                    exportFormat: "csv",
                    compressionEnabled: false,
                    shuffleOnExport: false,
                    includeMetadata: false,
                    splitTrain: 100,
                    splitVal: 0,
                    splitTest: 0,
                    wires: [["n2"]]
                },
                cfg
            ),
            { id: "n2", type: "helper" }
        ];
        return new Promise((resolve) => {
            helper.settings({ userDir });
            helper.load(collectorNode, flow, () => {
                const n1 = helper.getNode("n1");
                const seen = [];
                helper.getNode("n2").on("input", (m) => seen.push(m));
                resolve({ n1, seen });
            });
        });
    }

    function filesIn(dir) {
        return fs.existsSync(dir)
            ? fs
                  .readdirSync(dir)
                  .filter((f) => !f.endsWith(".part"))
                  .sort()
            : [];
    }

    function csvRows(file) {
        return fs.readFileSync(file, "utf8").trim().split("\n");
    }

    // ---- Finding 2: streaming mode writes only the stream file ----

    it("streaming mode with autoSave + flushOnDeploy on writes only the stream file, also on close", async () => {
        const { n1 } = await load({
            mode: "streaming",
            bufferSize: 5,
            autoSave: true,
            flushOnDeploy: true,
            includeMetadata: true,
            splitTrain: 80,
            splitVal: 10,
            splitTest: 10
        });
        for (let i = 0; i < 12; i++) {
            n1.receive({ payload: i });
            await sleep(2);
        }
        await sleep(150);
        expect(filesIn(dataDir)).toEqual(["ds_stream.jsonl"]);
        // The stats buffer stays bounded at bufferSize.
        expect(n1.dataBuffer).toHaveLength(5);
        expect(n1.dataBuffer.map((s) => s.values[0])).toEqual([7, 8, 9, 10, 11]);

        await helper.unload();
        expect(filesIn(dataDir)).toEqual(["ds_stream.jsonl"]);
        const lines = fs.readFileSync(path.join(dataDir, "ds_stream.jsonl"), "utf8").trim().split("\n");
        expect(lines.map((l) => JSON.parse(l).features[0])).toEqual(Array.from({ length: 12 }, (_, i) => i));
    });

    it("streaming mode still honours an explicit export action", async () => {
        const { n1, seen } = await load({ mode: "streaming", bufferSize: 5 });
        for (let i = 0; i < 3; i++) n1.receive({ payload: i });
        await sleep(50);
        n1.receive({ action: "export" });
        await sleep(150);
        expect(seen[0].payload.success).toBe(true);
        expect(seen[0].payload.samples).toBe(3);
        expect(filesIn(dataDir)).toHaveLength(2); // stream file + the requested export
    });

    // ---- Finding 3: maxFiles counts whole exports ----

    it("maxFiles counts exports (split + metadata files together) and never deletes the export just written", async () => {
        const { n1, seen } = await load({
            bufferSize: 20,
            autoSave: true,
            maxFiles: 2,
            includeMetadata: true,
            splitTrain: 80,
            splitVal: 10,
            splitTest: 10
        });
        for (let i = 0; i < 20; i++) n1.receive({ payload: i });
        await sleep(250);
        const files = filesIn(dataDir);
        expect(files.map((f) => f.replace(/^ds_[^_]+_/, ""))).toEqual([
            "metadata.json",
            "test.csv",
            "train.csv",
            "val.csv"
        ]);
        // All 20 samples are on disk: nothing of the export was pruned.
        const total = files
            .filter((f) => f.endsWith(".csv"))
            .reduce((sum, f) => sum + csvRows(path.join(dataDir, f)).length - 1, 0);
        expect(total).toBe(20);
        expect(seen).toHaveLength(0);
    });

    it("maxFiles keeps the newest N exports and deletes older ones as whole units", async () => {
        const { n1 } = await load({
            bufferSize: 2,
            autoSave: true,
            maxFiles: 2,
            includeMetadata: true,
            splitTrain: 50,
            splitVal: 50,
            splitTest: 0
        });
        for (let i = 0; i < 8; i++) {
            n1.receive({ payload: i });
            await sleep(15);
        }
        await sleep(200);
        const files = filesIn(dataDir);
        const stems = [...new Set(files.map((f) => f.replace(/_(train|val|test|metadata)\.(csv|json)$/, "")))];
        expect(stems).toHaveLength(2);
        // Every surviving export is complete: train + val + metadata.
        for (const stem of stems) {
            expect(files.filter((f) => f.startsWith(stem + "_")).length).toBe(3);
        }
        // The newest export (samples 6 and 7) survived.
        const values = files
            .filter((f) => f.endsWith(".csv"))
            .flatMap((f) => csvRows(path.join(dataDir, f)).slice(1))
            .map((row) => Number(row.split(",")[1]))
            .sort((a, b) => a - b);
        expect(values).toEqual([4, 5, 6, 7]);
    });

    // ---- Finding 4: split arithmetic ----

    it("a 0 % test share writes no test file; the rounding remainder goes to train", async () => {
        const { n1, seen } = await load({ splitTrain: 70, splitVal: 30, splitTest: 0 });
        for (let i = 0; i < 5; i++) n1.receive({ payload: i });
        await sleep(20);
        n1.receive({ action: "export" });
        await sleep(150);
        expect(seen[0].payload.splits).toEqual({ train: 4, val: 1, test: 0 });
        expect(filesIn(dataDir).filter((f) => /_test\./.test(f))).toEqual([]);
    });

    it("ratios not adding up to 100 are scaled (and warned about) instead of dumping the rest into test", async () => {
        const { n1, seen } = await load({ splitTrain: 50, splitVal: 30, splitTest: 0 });
        const warnings = [];
        n1.warn = (w) => warnings.push(String(w));
        for (let i = 0; i < 8; i++) n1.receive({ payload: i });
        await sleep(20);
        n1.receive({ action: "export" });
        await sleep(150);
        // 50:30 of 8 → 5 / 3 / 0 (the old code: 4 / 2 / 2).
        expect(seen[0].payload.splits).toEqual({ train: 5, val: 3, test: 0 });
        expect(n1.splitRatio.train).toBeCloseTo(0.625, 6);
        expect(n1.splitRatio.val).toBeCloseTo(0.375, 6);
        expect(n1.splitRatio.test).toBe(0);
    });

    it("the deploy-time split warning names the configured total", async () => {
        const flow = [
            {
                id: "n1",
                type: "training-data-collector",
                datasetName: "ds",
                autoSave: false,
                flushOnDeploy: false,
                splitTrain: 50,
                splitVal: 30,
                splitTest: 0,
                wires: []
            }
        ];
        helper.settings({ userDir });
        await new Promise((resolve) => helper.load(collectorNode, flow, resolve));
        // Issued from the constructor, so it shows up in the runtime log.
        const warned = helper
            .log()
            .args.map((a) => a[0])
            .filter((e) => e && e.id === "n1" && /split adds up to 80%, scaled to 62.5% \/ 37.5% \/ 0%/.test(e.msg));
        expect(warned).toHaveLength(1);
    });

    it("the default 80/10/10 split is unchanged", async () => {
        const { n1, seen } = await load({ splitTrain: 80, splitVal: 10, splitTest: 10 });
        for (let i = 0; i < 10; i++) n1.receive({ payload: i });
        await sleep(20);
        n1.receive({ action: "export" });
        await sleep(150);
        expect(seen[0].payload.splits).toEqual({ train: 8, val: 1, test: 1 });
    });

    // ---- Finding 5: no label / severity / timestamp in auto-detected features ----

    it("auto-detected payload features exclude label, severity, timestamp and a payload.<key> label field", async () => {
        const { n1, seen } = await load({
            labelMode: "fromMessage",
            labelField: "payload.state",
            includeTimestamp: true
        });
        n1.receive({ payload: { timestamp: 1700000000000, temp: 65, vib: 2.1, state: 1, label: 3, severity: 0.4 } });
        n1.receive({ payload: { timestamp: 1700000001000, temp: 91, vib: 7.9, state: 0, label: 2, severity: 0.9 } });
        await sleep(20);
        n1.receive({ action: "export" });
        await sleep(150);
        expect(n1.featureNames).toEqual(["temp", "vib"]);
        const rows = csvRows(seen[0].payload.files[0]);
        expect(rows[0]).toBe("timestamp,temp,vib,label,severity");
        expect(rows[1].split(",").slice(1)).toEqual(["65", "2.1", "1", "0"]);
        expect(rows[2].split(",").slice(1)).toEqual(["91", "7.9", "0", "0"]);
    });

    it("the default label field (msg.label) also keeps payload.label out of the features", async () => {
        const { n1 } = await load({ includeTimestamp: false });
        n1.receive({ payload: { temp: 65, label: 3 }, label: "ok" });
        await sleep(20);
        expect(n1.featureNames).toEqual(["temp"]);
        expect(n1.dataBuffer[0].label).toBe("ok");
    });

    // ---- Finding 6: undefined in an array payload ----

    it("an undefined element in an array payload is replaced with 0 and warned about, not thrown", async () => {
        const { n1 } = await load({});
        const warnings = [];
        const errors = [];
        n1.warn = (w) => warnings.push(String(w));
        n1.error = (e) => errors.push(String(e));
        n1.receive({ payload: [1, undefined, 3] });
        await sleep(30);
        expect(errors).toEqual([]);
        expect(warnings).toEqual([expect.stringMatching(/feature_1\): undefined — replaced with 0/)]);
        expect(n1.dataBuffer[0].values).toEqual([1, 0, 3]);
    });

    // ---- Finding 7: admin routes see outputPath sub-directories ----

    it("lists and downloads exports written to an outputPath sub-directory", async () => {
        const { n1, seen } = await load({ datasetName: "motor", outputPath: "line1" });
        n1.receive({ payload: { temp: 65 } });
        await sleep(20);
        n1.receive({ action: "export" });
        await sleep(150);
        const file = seen[0].payload.files[0];
        expect(path.dirname(file)).toBe(path.join(dataDir, "line1"));
        const base = path.basename(file);

        const list = await helper.request().get("/training-data-collector/datasets");
        expect(list.status).toBe(200);
        expect(list.body.datasets.map((d) => d.name)).toEqual(["line1/" + base]);

        const byPath = await helper
            .request()
            .get("/training-data-collector/download/" + encodeURIComponent("line1/" + base));
        expect(byPath.status).toBe(200);
        expect(byPath.text).toBe(fs.readFileSync(file, "utf8"));

        // A bare name is found in the sub-directory when it is unique.
        const byName = await helper.request().get("/training-data-collector/download/" + base);
        expect(byName.status).toBe(200);
        expect(byName.text).toBe(fs.readFileSync(file, "utf8"));
    });

    it("download refuses traversal and symlinked directories out of the data dir; listing skips them", async () => {
        await load({});
        fs.mkdirSync(path.join(dataDir, "line1"), { recursive: true });
        fs.writeFileSync(path.join(dataDir, "line1", "ok.csv"), "a\n1");
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), "tdc-outside-"));
        try {
            fs.writeFileSync(path.join(outside, "secret.csv"), "top secret");
            fs.writeFileSync(path.join(userDir, "secret.csv"), "top secret");
            fs.symlinkSync(outside, path.join(dataDir, "escape"));

            for (const name of [
                "../secret.csv",
                "line1/../../secret.csv",
                "escape/secret.csv",
                "/etc/passwd",
                "line1//ok.csv",
                "./line1/ok.csv"
            ]) {
                const res = await helper.request().get("/training-data-collector/download/" + encodeURIComponent(name));
                expect([400, 404]).toContain(res.status);
                expect(res.text).not.toContain("top secret");
            }

            const list = await helper.request().get("/training-data-collector/datasets");
            expect(list.body.datasets.map((d) => d.name)).toEqual(["line1/ok.csv"]);
        } finally {
            fs.rmSync(outside, { recursive: true, force: true });
        }
    });

    it("an ambiguous bare file name is refused with the candidates", async () => {
        await load({});
        for (const sub of ["a", "b"]) {
            fs.mkdirSync(path.join(dataDir, sub), { recursive: true });
            fs.writeFileSync(path.join(dataDir, sub, "same.csv"), sub);
        }
        const res = await helper.request().get("/training-data-collector/download/same.csv");
        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/a\/same\.csv.*b\/same\.csv/);
    });

    it("the listing is bounded in depth", async () => {
        await load({});
        const deep = path.join(dataDir, "1", "2", "3", "4", "5");
        fs.mkdirSync(deep, { recursive: true });
        fs.writeFileSync(path.join(dataDir, "1", "2", "3", "4", "ok.csv"), "x");
        fs.writeFileSync(path.join(deep, "too-deep.csv"), "x");
        const list = await helper.request().get("/training-data-collector/datasets");
        expect(list.body.datasets.map((d) => d.name)).toEqual(["1/2/3/4/ok.csv"]);
    });

    // ---- Finding 1: Window Overlap is reachable in the editor ----

    it("the editor shows the Window Overlap row in time-series mode", () => {
        const html = fs.readFileSync(path.join(__dirname, "../nodes/training-data-collector.html"), "utf8");
        const handler = html.slice(html.indexOf('$("#node-input-mode").on("change"'));
        const body = handler.slice(0, handler.indexOf(".trigger("));
        expect(body).toContain("#window-overlap-row");
        expect(body).toContain("#window-settings-row");
    });
});
