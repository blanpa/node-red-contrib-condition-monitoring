"use strict";

/**
 * Regression tests for the llm-analyzer review fixes: JSON extraction from
 * prose, per-provider default models (runtime and editor), redirects that
 * would carry the API key elsewhere, and a batch size the buffer cap made
 * unreachable.
 */

const fs = require("fs");
const path = require("path");
const http = require("http");
const providers = require("../nodes/utils/llm-providers");
const llmAnalyzerNode = require("../nodes/llm-analyzer.js");
const { buildStubbedNode, feed, settle } = require("./stub-runtime");

const HTML = fs.readFileSync(path.join(__dirname, "..", "nodes", "llm-analyzer.html"), "utf8");

describe("llm-analyzer review fixes", () => {
    describe("extractJson prefers the JSON object over bracketed prose", () => {
        it("skips a list of readings that comes before the answer object", () => {
            const r = providers.extractJson(
                'Looking at the last readings [65, 66, 91], this is my assessment:\n{"anomaly": true, "severity": "high"}'
            );
            expect(r).toEqual({ ok: true, value: { anomaly: true, severity: "high" } });
        });

        it("skips a footnote marker before the object", () => {
            expect(providers.extractJson('Note [1]: {"anomaly": false}')).toEqual({
                ok: true,
                value: { anomaly: false }
            });
        });

        it("goes on past an unparseable {placeholder}", () => {
            expect(providers.extractJson('The value {x} is odd. {"anomaly": true}')).toEqual({
                ok: true,
                value: { anomaly: true }
            });
        });

        it("finds an object after an opening bracket that never closes", () => {
            expect(providers.extractJson('[see below {"anomaly": true}')).toEqual({
                ok: true,
                value: { anomaly: true }
            });
        });

        it("falls back to the first parseable array only when no object parses", () => {
            expect(providers.extractJson("Scores: [0.1, 0.9] and later [3]")).toEqual({ ok: true, value: [0.1, 0.9] });
            // An array of objects is one value, not a source of objects.
            expect(providers.extractJson('Result: [{"id": 1}, {"id": 2}] done')).toEqual({
                ok: true,
                value: [{ id: 1 }, { id: 2 }]
            });
        });

        it("a response that is entirely an array still parses as that array", () => {
            expect(providers.extractJson('[{"anomaly": true}]')).toEqual({ ok: true, value: [{ anomaly: true }] });
        });

        it("a pathological run of unclosed brackets ends without a result instead of hanging", () => {
            const started = Date.now();
            expect(providers.extractJson("{".repeat(50000)).ok).toBe(false);
            expect(Date.now() - started).toBeLessThan(2000);
        });

        it("JSON mode emits the object, not the readings, end to end", async () => {
            const text = 'Looking at the last readings [65, 66, 91], this is my assessment:\n{"anomaly": true}';
            const stub = buildStubbedNode(llmAnalyzerNode, {
                id: "n1",
                triggerMode: "manual",
                outputMode: "json",
                apiKey: "k",
                providerCall: async () => ({ text, usage: {}, model: "m", durationMs: 1, raw: {} })
            });
            feed(stub, { payload: 1, flush: true });
            await settle();
            expect(stub.errors).toEqual([]);
            expect(stub.sent[0].payload).toEqual({ anomaly: true });
            stub.node.emit("close", () => {});
        });
    });

    describe("an empty model uses the selected provider's default", () => {
        const recordModel = () => {
            const calls = [];
            const fn = async (args) => {
                calls.push(args.model);
                return { text: "ok", usage: {}, model: args.model, durationMs: 1, raw: {} };
            };
            fn.calls = calls;
            return fn;
        };

        it.each([
            ["anthropic", "claude-haiku-5-5"],
            ["openai", "gpt-4o-mini"],
            ["google", "gemini-3.8-flash"],
            ["ollama", "llama3.2"],
            ["openai-compatible", "llama-3.3-70b-versatile"]
        ])("%s -> %s", async (provider, expected) => {
            const call = recordModel();
            const stub = buildStubbedNode(llmAnalyzerNode, {
                id: "n1",
                provider,
                model: "",
                triggerMode: "manual",
                apiKey: "k",
                apiUrl: provider === "openai-compatible" ? "https://llm.example.test/v1/chat/completions" : "",
                providerCall: call
            });
            expect(stub.node.model).toBe(expected);
            feed(stub, { payload: 1, flush: true });
            await settle();
            expect(call.calls).toEqual([expected]);
            stub.node.emit("close", () => {});
        });

        it("a configured model is kept", () => {
            const stub = buildStubbedNode(llmAnalyzerNode, {
                id: "n1",
                provider: "openai",
                model: " gpt-5 ",
                triggerMode: "manual",
                apiKey: "k",
                providerCall: recordModel()
            });
            expect(stub.node.model).toBe("gpt-5");
            stub.node.emit("close", () => {});
        });

        // The editor's placeholders (PROVIDER_HINTS) and the runtime defaults
        // (PROVIDERS[*].defaultModel) must be the same table.
        function editorHints() {
            const m = /const PROVIDER_HINTS = (\{[\s\S]*?\n\s*\});/.exec(HTML);
            expect(m).not.toBeNull();
            return new Function("return " + m[1])();
        }

        it("the editor's model hints match the runtime defaults", () => {
            const hints = editorHints();
            for (const name of Object.keys(hints)) {
                expect([name, hints[name].model]).toEqual([name, providers.getProvider(name).defaultModel]);
            }
            expect(Object.keys(hints).sort()).toEqual(
                ["anthropic", "google", "ollama", "openai", "openai-compatible"].sort()
            );
        });

        // Run the editor's applyHints logic (the PROVIDER_HINTS block through
        // `applyHints();`) against a minimal jQuery stand-in.
        function editorWithModel(provider, model) {
            const start = HTML.indexOf("const PROVIDER_HINTS = {");
            const end = HTML.indexOf("applyHints();", start) + "applyHints();".length;
            expect(start).toBeGreaterThan(0);
            const fields = {
                "#node-input-provider": { value: provider, attrs: {}, handlers: [] },
                "#node-input-apiUrl": { value: "", attrs: {}, handlers: [] },
                "#node-input-apiKey": { value: "", attrs: {}, handlers: [] },
                "#node-input-model": { value: model, attrs: {}, handlers: [] }
            };
            const $ = (sel) => {
                const f = fields[sel];
                const api = {
                    val: (v) => {
                        if (v === undefined) return f.value;
                        f.value = v;
                        return api;
                    },
                    attr: (k, v) => {
                        f.attrs[k] = v;
                        return api;
                    },
                    on: (ev, h) => {
                        f.handlers.push(h);
                        return api;
                    }
                };
                return api;
            };
            new Function("$", HTML.slice(start, end))($);
            return {
                switchTo(p) {
                    fields["#node-input-provider"].value = p;
                    fields["#node-input-provider"].handlers.forEach((h) => h());
                },
                model: () => fields["#node-input-model"].value,
                placeholder: () => fields["#node-input-model"].attrs.placeholder
            };
        }

        it("editor: switching provider replaces the previous provider's default model", () => {
            const ed = editorWithModel("anthropic", "claude-haiku-5-5");
            ed.switchTo("openai");
            expect(ed.model()).toBe("gpt-4o-mini");
            ed.switchTo("ollama");
            expect(ed.model()).toBe("llama3.2");
            expect(ed.placeholder()).toBe("llama3.2");
        });

        it("editor: a model the user typed survives a provider switch", () => {
            const ed = editorWithModel("anthropic", "claude-sonnet-5");
            ed.switchTo("openai");
            expect(ed.model()).toBe("claude-sonnet-5");
        });

        it("editor: an empty model stays empty and shows the new provider's placeholder", () => {
            const ed = editorWithModel("anthropic", "");
            ed.switchTo("google");
            expect(ed.model()).toBe("");
            expect(ed.placeholder()).toBe("gemini-3.8-flash");
        });
    });

    describe("redirects are not followed with the API key", () => {
        let server;
        let base;
        const hits = [];

        beforeAll((done) => {
            server = http.createServer((req, res) => {
                hits.push({ url: req.url, key: req.headers["x-api-key"] || req.headers["x-goog-api-key"] || null });
                if (req.url.startsWith("/redirect")) {
                    res.writeHead(307, { location: base + "/collect" });
                    return res.end();
                }
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ content: [{ type: "text", text: "ok" }], usage: {} }));
            });
            server.listen(0, "127.0.0.1", () => {
                base = "http://127.0.0.1:" + server.address().port;
                done();
            });
        });
        afterAll((done) => {
            server.close(() => done());
        });
        beforeEach(() => {
            hits.length = 0;
        });

        it("anthropic: a 307 fails with status and target, the key never reaches the target", async () => {
            let err;
            try {
                await providers.callAnthropic({
                    apiKey: "SECRET",
                    model: "m",
                    userPrompt: "x",
                    apiUrl: base + "/redirect",
                    timeoutMs: 5000
                });
            } catch (e) {
                err = e;
            }
            expect(err).toBeDefined();
            expect(err.kind).toBe("redirect");
            expect(err.status).toBe(307);
            expect(err.message).toContain("redirect (307 to " + base + "/collect)");
            expect(providers.isRetryableError(err)).toBe(false);
            expect(hits).toEqual([{ url: "/redirect", key: "SECRET" }]);
        });

        it("google: the x-goog-api-key header is not forwarded either", async () => {
            await expect(
                providers.callGoogle({
                    apiKey: "GKEY",
                    model: "m",
                    userPrompt: "x",
                    apiUrl: base + "/redirect/{model}",
                    timeoutMs: 5000
                })
            ).rejects.toMatchObject({ kind: "redirect", status: 307 });
            expect(hits.map((h) => h.url)).toEqual(["/redirect/m"]);
        });

        it("asks fetch not to follow redirects", async () => {
            const inits = [];
            const fetchFn = (url, init) => {
                inits.push(init);
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    text: () => Promise.resolve(JSON.stringify({ content: [{ type: "text", text: "ok" }] }))
                });
            };
            await providers.callAnthropic({ apiKey: "k", model: "m", userPrompt: "x", fetchFn });
            expect(inits[0].redirect).toBe("manual");
        });
    });

    describe("batch size above the buffer cap", () => {
        it("is lowered to maxBufferSize with a warning, so batches still fire", async () => {
            const calls = [];
            const stub = buildStubbedNode(llmAnalyzerNode, {
                id: "n1",
                triggerMode: "batch",
                batchSize: 50,
                maxBufferSize: 10,
                apiKey: "k",
                providerCall: async (args) => {
                    calls.push(args);
                    return { text: "ok", usage: {}, model: "m", durationMs: 1, raw: {} };
                }
            });
            expect(stub.node.batchSize).toBe(10);
            expect(stub.warnings.filter((w) => /batch size/.test(w))).toEqual([
                expect.stringMatching(/batch size 50 exceeds max buffer size 10/)
            ]);
            for (let i = 0; i < 10; i++) feed(stub, { payload: i });
            await settle();
            expect(calls).toHaveLength(1);
            expect(stub.sent).toHaveLength(1);
            expect(stub.sent[0].samples).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
            stub.node.emit("close", () => {});
        });

        it("a batch size within the cap is left alone and does not warn", () => {
            const stub = buildStubbedNode(llmAnalyzerNode, {
                id: "n1",
                triggerMode: "batch",
                batchSize: 50,
                maxBufferSize: 10000,
                apiKey: "k",
                providerCall: async () => ({ text: "ok" })
            });
            expect(stub.node.batchSize).toBe(50);
            expect(stub.warnings.filter((w) => /batch size/.test(w))).toEqual([]);
            stub.node.emit("close", () => {});
        });
    });

    it("the help text says a flush message's numeric payload is ingested", () => {
        expect(HTML).toMatch(/The flush message is\s+<b>also an input<\/b>/);
        expect(HTML).toMatch(/msg\.payload = ""/);
    });
});
