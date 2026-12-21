"use strict";

const http = require("http");

const createMlflowClient = require("../nodes/ml-inference-mlflow");

describe("ml-inference-mlflow", () => {
    let server;
    let base;
    let handler;
    const { mlflowApiRequest, MLflowTracker } = createMlflowClient({
        log: { warn() {}, info() {}, debug() {} }
    });

    beforeAll((done) => {
        server = http.createServer((req, res) => {
            req.resume();
            req.on("end", () => handler(req, res));
        });
        server.listen(0, "127.0.0.1", () => {
            base = "http://127.0.0.1:" + server.address().port;
            done();
        });
    });

    afterAll((done) => {
        if (server.closeAllConnections) server.closeAllConnections();
        server.close(done);
    });

    beforeEach(() => {
        handler = (req, res) => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, url: req.url }));
        };
    });

    /** Headers and part of the body go out, then the server dies. */
    function dieMidResponse(req, res) {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": 1000 });
        res.write('{"model_version": {"sour');
        setTimeout(() => res.socket.destroy(), 20);
    }

    describe("mlflowApiRequest", () => {
        it("parses a 2xx JSON reply", async () => {
            await expect(mlflowApiRequest(base + "/api/2.0/x?a=1", "GET")).resolves.toEqual({
                ok: true,
                url: "/api/2.0/x?a=1"
            });
        });

        it("rejects a non-2xx reply with the status", async () => {
            handler = (req, res) => {
                res.writeHead(404, { "Content-Type": "application/json" });
                res.end("{}");
            };
            await expect(mlflowApiRequest(base + "/x", "GET")).rejects.toThrow(/MLflow API error: 404/);
        });

        // Used to stay pending forever: only "data"/"end" were handled, and a
        // response cut off after the headers never ends. The registry download
        // and with it the node's whole load chain hung on it.
        it("rejects when the server dies mid-response", async () => {
            handler = dieMidResponse;
            const err = await mlflowApiRequest(base + "/x", "GET").catch((e) => e);
            expect(err).toBeInstanceOf(Error);
            expect(err.message).toMatch(/closed before the response was complete/);
            expect(err.code).toBe("ECONNRESET");
        });
    });

    describe("MLflowTracker._request", () => {
        it("parses a 2xx JSON reply", async () => {
            const tracker = new MLflowTracker(base, "exp");
            await expect(tracker._request("GET", "/api/2.0/y")).resolves.toEqual({ ok: true, url: "/api/2.0/y" });
        });

        it("rejects when the server dies mid-response", async () => {
            handler = dieMidResponse;
            const tracker = new MLflowTracker(base, "exp");
            const err = await tracker._request("POST", "/api/2.0/mlflow/runs/log-batch", { a: 1 }).catch((e) => e);
            expect(err).toBeInstanceOf(Error);
            expect(err.message).toMatch(/closed before the response was complete/);
        });
    });
});
