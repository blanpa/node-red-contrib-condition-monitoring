/**
 * LLM provider adapters for the `llm-analyzer` node.
 *
 * Each adapter implements the same contract:
 *
 *     async function callXxx({ apiKey, model, systemPrompt, userPrompt,
 *                              maxTokens, timeoutMs, apiUrl, fetchFn, signal }) {
 *         return { text, usage: { inputTokens, outputTokens },
 *                  model, finishReason, truncated, durationMs, raw };
 *     }
 *
 * `signal` is an optional AbortSignal: aborting it cancels the request.
 *
 * `fetchFn` is injectable — tests pass a stub instead of stubbing the
 * global. `apiUrl` is overridable so an integration test can point at a
 * mock HTTP server without monkey-patching anything.
 *
 * Phase 2 ships five providers:
 *   - anthropic            (Claude — native Messages API)
 *   - openai               (Chat Completions API)
 *   - google               (Gemini — generateContent API)
 *   - ollama               (local — /api/chat)
 *   - openai-compatible    (any OpenAI-shape endpoint: Groq, Together,
 *                           OpenRouter, DeepSeek, Mistral, vLLM, LMStudio…)
 */

"use strict";

const { isIsoDateLike } = require("./config-validator");

const DEFAULT_ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const DEFAULT_OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const DEFAULT_GOOGLE_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent";
const DEFAULT_OLLAMA_URL = "http://localhost:11434/api/chat";
const ANTHROPIC_VERSION = "2023-06-01";

class LlmHttpError extends Error {
    constructor(message, opts) {
        super(message);
        this.name = "LlmHttpError";
        this.status = opts && opts.status;
        this.kind = (opts && opts.kind) || "http";
        // Server-requested wait (Retry-After), in ms, when the response had one.
        this.retryAfterMs = opts && Number.isFinite(opts.retryAfterMs) ? opts.retryAfterMs : null;
    }
}

/**
 * Whether a failed call is worth repeating unchanged: timeouts, transport
 * errors, rate limits and server-side (5xx) failures. Auth, config, shape and
 * other 4xx errors will fail the same way again.
 */
function isRetryableError(err) {
    if (!err) return false;
    if (err.kind === "timeout" || err.kind === "network" || err.kind === "rate-limit") return true;
    return typeof err.status === "number" && (err.status === 408 || err.status >= 500);
}

/**
 * Parse a Retry-After header (delta-seconds or HTTP date) into milliseconds.
 * Returns null when absent or unparseable.
 */
function parseRetryAfter(value, now) {
    if (typeof value !== "string" || value.trim().length === 0) return null;
    const v = value.trim();
    if (/^\d+(\.\d+)?$/.test(v)) return Math.round(parseFloat(v) * 1000);
    const when = Date.parse(v);
    if (!Number.isFinite(when)) return null;
    return Math.max(0, when - (Number.isFinite(now) ? now : Date.now()));
}

/**
 * Parse and validate an endpoint URL. Only http(s) is accepted — the adapters
 * attach the API key to whatever this points at.
 *
 * @returns {{ok:true, url:URL}|{ok:false, reason:string}}
 */
function parseHttpUrl(raw) {
    if (typeof raw !== "string" || raw.trim().length === 0) {
        return { ok: false, reason: "URL must be a non-empty string" };
    }
    let url;
    try {
        url = new URL(raw.trim());
    } catch (_) {
        return { ok: false, reason: "not a valid absolute URL" };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        return { ok: false, reason: "only http(s) URLs are allowed (got '" + url.protocol + "')" };
    }
    return { ok: true, url };
}

/**
 * True when `candidate` is an http(s) URL on the same origin (scheme + host +
 * port) as `reference`.
 */
function isSameOrigin(candidate, reference) {
    const a = parseHttpUrl(candidate);
    const b = parseHttpUrl(reference);
    return a.ok && b.ok && a.url.origin === b.url.origin;
}

// ---------------------------------------------------------------------------
// Shared HTTP helper
// ---------------------------------------------------------------------------

/**
 * Run a single fetch with abort/timeout, parse the body as JSON, and map HTTP
 * status to an LlmHttpError class. Each provider adapter owns body shape and
 * response parsing — this only handles the wire mechanics.
 *
 * @returns {Promise<{parsed:any, rawText:string, durationMs:number, status:number}>}
 */
async function _httpCall({ url, headers, body, timeoutMs, fetchFn, providerLabel, signal }) {
    const controller = new AbortController();
    let timedOut = false;
    // The timer stays armed until the BODY has been read: fetch() resolves as
    // soon as the headers arrive, and a server that then stalls the body would
    // otherwise hang the caller forever.
    const t = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs);
    // Optional caller-side cancellation (node close / redeploy).
    const onExternalAbort = () => controller.abort();
    if (signal) {
        if (signal.aborted) controller.abort();
        else if (typeof signal.addEventListener === "function") signal.addEventListener("abort", onExternalAbort);
    }
    const startedAt = Date.now();

    const wrapTransportError = (err) => {
        if (timedOut) {
            return new LlmHttpError("LLM call timed out after " + timeoutMs + "ms", { kind: "timeout" });
        }
        if (controller.signal.aborted || (err && err.name === "AbortError")) {
            return new LlmHttpError("LLM call aborted", { kind: "aborted" });
        }
        return new LlmHttpError("network error: " + (err && err.message), { kind: "network" });
    };

    let res;
    let rawText;
    try {
        try {
            // Never follow redirects: fetch would re-send the API key header
            // (x-api-key, x-goog-api-key, Authorization on the same origin)
            // to wherever the Location points. "manual" hands the 3xx back
            // so it can be reported with its status and target.
            res = await fetchFn(url, {
                method: "POST",
                headers,
                body: typeof body === "string" ? body : JSON.stringify(body),
                signal: controller.signal,
                redirect: "manual"
            });
        } catch (err) {
            throw wrapTransportError(err);
        }
        if (isRedirect(res)) {
            let target = null;
            if (res.headers && typeof res.headers.get === "function") target = res.headers.get("location");
            // Free the connection; the redirect body is of no interest.
            if (res.body && typeof res.body.cancel === "function") res.body.cancel().catch(() => {});
            throw new LlmHttpError(
                providerLabel +
                    " API answered with a redirect (" +
                    (res.status || "opaque") +
                    (target ? " to " + String(target).slice(0, 200) : "") +
                    "); redirects are not followed so the API key is not sent to another URL — " +
                    "set the API URL to the final endpoint",
                { status: res.status || undefined, kind: "redirect" }
            );
        }
        try {
            // Race the body read against the abort signal so an injected or
            // misbehaving fetch whose text() ignores the signal still times out.
            rawText = await Promise.race([
                res.text(),
                new Promise((_, reject) => {
                    const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
                    if (controller.signal.aborted) fail();
                    else controller.signal.addEventListener("abort", fail);
                })
            ]);
        } catch (err) {
            throw wrapTransportError(err);
        }
    } finally {
        clearTimeout(t);
        if (signal && typeof signal.removeEventListener === "function") {
            signal.removeEventListener("abort", onExternalAbort);
        }
    }

    const durationMs = Date.now() - startedAt;
    let parsed = null;
    try {
        parsed = rawText ? JSON.parse(rawText) : null;
    } catch (_) {
        // leave parsed null on non-JSON
    }

    if (!res.ok) {
        const detail =
            (parsed && parsed.error && (parsed.error.message || parsed.error)) ||
            (parsed && parsed.message) ||
            rawText ||
            "(no body)";
        const detailText = typeof detail === "string" ? detail : JSON.stringify(detail);
        let retryAfterMs = null;
        if (res.headers && typeof res.headers.get === "function") {
            retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
        }
        throw new LlmHttpError(providerLabel + " API " + res.status + ": " + String(detailText).slice(0, 400), {
            status: res.status,
            kind: res.status === 401 || res.status === 403 ? "auth" : res.status === 429 ? "rate-limit" : "http",
            retryAfterMs
        });
    }

    return { parsed, rawText, durationMs, status: res.status };
}

// A 3xx answer to a redirect: "manual" fetch. Browsers report an opaque
// "opaqueredirect" response with status 0 instead; treat that alike.
function isRedirect(res) {
    if (!res) return false;
    if (res.type === "opaqueredirect") return true;
    return res.status >= 300 && res.status < 400 && res.status !== 304;
}

function _validateCommon(args, providerLabel, requireApiKey = true) {
    if (!args || typeof args !== "object") {
        throw new TypeError(providerLabel + ": args object required");
    }
    const fetchFn = args.fetchFn || globalThis.fetch;
    if (typeof fetchFn !== "function") {
        throw new LlmHttpError("global fetch unavailable — Node 18+ required", { kind: "config" });
    }
    if (requireApiKey && (typeof args.apiKey !== "string" || args.apiKey.length === 0)) {
        throw new LlmHttpError("apiKey is required", { kind: "config" });
    }
    if (typeof args.model !== "string" || args.model.length === 0) {
        throw new LlmHttpError("model is required", { kind: "config" });
    }
    if (typeof args.userPrompt !== "string" || args.userPrompt.length === 0) {
        throw new LlmHttpError("userPrompt is required", { kind: "config" });
    }
    return fetchFn;
}

// ---------------------------------------------------------------------------
// Anthropic
// ---------------------------------------------------------------------------

async function callAnthropic(args) {
    const fetchFn = _validateCommon(args, "anthropic");
    const url = (args.apiUrl && String(args.apiUrl).trim()) || DEFAULT_ANTHROPIC_URL;
    const maxTokens = Number.isFinite(args.maxTokens) ? args.maxTokens : 1024;
    const timeoutMs = Number.isFinite(args.timeoutMs) ? args.timeoutMs : 30000;

    const body = {
        model: args.model,
        max_tokens: maxTokens,
        messages: [{ role: "user", content: args.userPrompt }]
    };
    if (args.systemPrompt) body.system = args.systemPrompt;

    const { parsed, durationMs } = await _httpCall({
        url,
        headers: {
            "x-api-key": args.apiKey,
            "anthropic-version": ANTHROPIC_VERSION,
            "content-type": "application/json",
            accept: "application/json"
        },
        body,
        timeoutMs,
        fetchFn,
        signal: args.signal,
        providerLabel: "Anthropic"
    });

    if (!parsed || !Array.isArray(parsed.content)) {
        throw new LlmHttpError("Anthropic response missing content[]", { kind: "shape" });
    }
    // A refusal comes back as HTTP 200 with no text. Passing that through as
    // an empty payload hides what happened; it is an error of its own class
    // (not retryable: the same prompt would be refused again).
    if (parsed.stop_reason === "refusal") {
        const detail =
            parsed.stop_details && typeof parsed.stop_details === "object"
                ? [parsed.stop_details.category, parsed.stop_details.explanation].filter(Boolean).join(": ")
                : "";
        throw new LlmHttpError(
            "Anthropic refused the request (stop_reason: refusal" + (detail ? "; " + detail : "") + ")",
            { kind: "refusal" }
        );
    }
    const text = parsed.content
        .filter((c) => c && c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
        .join("");
    const usage = parsed.usage || {};
    return {
        text,
        usage: {
            inputTokens: Number(usage.input_tokens) || 0,
            outputTokens: Number(usage.output_tokens) || 0
        },
        model: parsed.model || args.model,
        finishReason: typeof parsed.stop_reason === "string" ? parsed.stop_reason : null,
        truncated: parsed.stop_reason === "max_tokens",
        durationMs,
        raw: parsed
    };
}

// ---------------------------------------------------------------------------
// OpenAI (Chat Completions API)
// ---------------------------------------------------------------------------

async function callOpenAI(args) {
    return _callOpenAIShape(args, {
        defaultUrl: DEFAULT_OPENAI_URL,
        providerLabel: "OpenAI",
        requireApiKey: true,
        requireApiUrl: false,
        // OpenAI deprecated `max_tokens` in favour of `max_completion_tokens`;
        // the o-series / reasoning models reject the old name outright.
        maxTokensField: "max_completion_tokens"
    });
}

/**
 * Generic OpenAI-compatible adapter — anything that speaks the
 * Chat Completions schema (Groq, Together, OpenRouter, DeepSeek,
 * Mistral API, vLLM, LMStudio, …). The user must supply `apiUrl`
 * pointing at the provider's chat-completions endpoint.
 */
async function callOpenAICompatible(args) {
    return _callOpenAIShape(args, {
        defaultUrl: null, // user MUST supply apiUrl
        providerLabel: "OpenAI-compatible",
        requireApiKey: true,
        requireApiUrl: true,
        // Third-party hosts overwhelmingly still implement the original name.
        maxTokensField: "max_tokens"
    });
}

async function _callOpenAIShape(args, opts) {
    const fetchFn = _validateCommon(args, opts.providerLabel, opts.requireApiKey);
    const url = (args.apiUrl && String(args.apiUrl).trim()) || opts.defaultUrl;
    if (!url) {
        throw new LlmHttpError(opts.providerLabel + ": apiUrl is required (no default endpoint)", {
            kind: "config"
        });
    }
    const maxTokens = Number.isFinite(args.maxTokens) ? args.maxTokens : 1024;
    const timeoutMs = Number.isFinite(args.timeoutMs) ? args.timeoutMs : 30000;

    const messages = [];
    if (args.systemPrompt) messages.push({ role: "system", content: args.systemPrompt });
    messages.push({ role: "user", content: args.userPrompt });

    const body = {
        model: args.model,
        messages
    };
    body[opts.maxTokensField || "max_tokens"] = maxTokens;

    const headers = {
        "content-type": "application/json",
        accept: "application/json"
    };
    if (args.apiKey) headers["authorization"] = "Bearer " + args.apiKey;

    const { parsed, durationMs } = await _httpCall({
        url,
        headers,
        body,
        timeoutMs,
        fetchFn,
        signal: args.signal,
        providerLabel: opts.providerLabel
    });

    if (!parsed || !Array.isArray(parsed.choices) || parsed.choices.length === 0) {
        throw new LlmHttpError(opts.providerLabel + " response missing choices[]", { kind: "shape" });
    }
    const choice = parsed.choices[0];
    const text =
        (choice && choice.message && typeof choice.message.content === "string" && choice.message.content) || "";
    const usage = parsed.usage || {};
    return {
        text,
        usage: {
            inputTokens: Number(usage.prompt_tokens) || 0,
            outputTokens: Number(usage.completion_tokens) || 0
        },
        model: parsed.model || args.model,
        finishReason: choice && typeof choice.finish_reason === "string" ? choice.finish_reason : null,
        truncated: !!choice && choice.finish_reason === "length",
        durationMs,
        raw: parsed
    };
}

// ---------------------------------------------------------------------------
// Google (Gemini — generateContent API)
// ---------------------------------------------------------------------------

async function callGoogle(args) {
    const fetchFn = _validateCommon(args, "Google");
    const baseUrl = (args.apiUrl && String(args.apiUrl).trim()) || DEFAULT_GOOGLE_URL;
    // Default URL has a `{model}` placeholder; substitute. If user provided a
    // full URL with `{model}` they get the same treatment, which is a feature.
    // The key travels in the `x-goog-api-key` header, never in the query
    // string — URLs end up in proxy and access logs.
    const url = baseUrl.replace("{model}", encodeURIComponent(args.model));
    const maxTokens = Number.isFinite(args.maxTokens) ? args.maxTokens : 1024;
    const timeoutMs = Number.isFinite(args.timeoutMs) ? args.timeoutMs : 30000;

    const body = {
        contents: [{ role: "user", parts: [{ text: args.userPrompt }] }],
        generationConfig: { maxOutputTokens: maxTokens }
    };
    if (args.systemPrompt) {
        body.systemInstruction = { parts: [{ text: args.systemPrompt }] };
    }

    const { parsed, durationMs } = await _httpCall({
        url,
        headers: {
            "content-type": "application/json",
            accept: "application/json",
            "x-goog-api-key": args.apiKey
        },
        body,
        timeoutMs,
        fetchFn,
        signal: args.signal,
        providerLabel: "Google"
    });

    if (!parsed || !Array.isArray(parsed.candidates) || parsed.candidates.length === 0) {
        // Gemini returns `promptFeedback` with a blocking reason in some cases.
        const blockReason = parsed && parsed.promptFeedback && parsed.promptFeedback.blockReason;
        throw new LlmHttpError(
            "Google response missing candidates[]" + (blockReason ? " (blocked: " + blockReason + ")" : ""),
            { kind: blockReason ? "blocked" : "shape" }
        );
    }
    const cand = parsed.candidates[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    const text = parts
        .filter((p) => p && typeof p.text === "string")
        .map((p) => p.text)
        .join("");
    const meta = parsed.usageMetadata || {};
    return {
        text,
        usage: {
            inputTokens: Number(meta.promptTokenCount) || 0,
            outputTokens: Number(meta.candidatesTokenCount) || 0
        },
        model: parsed.modelVersion || args.model,
        finishReason: cand && typeof cand.finishReason === "string" ? cand.finishReason : null,
        truncated: !!cand && cand.finishReason === "MAX_TOKENS",
        durationMs,
        raw: parsed
    };
}

// ---------------------------------------------------------------------------
// Ollama (local)
// ---------------------------------------------------------------------------

async function callOllama(args) {
    // Ollama doesn't require an API key. Some hosted forwarders do — accept
    // an optional apiKey and add it as Bearer if present.
    const fetchFn = _validateCommon(args, "Ollama", false);
    const url = (args.apiUrl && String(args.apiUrl).trim()) || DEFAULT_OLLAMA_URL;
    const maxTokens = Number.isFinite(args.maxTokens) ? args.maxTokens : 1024;
    const timeoutMs = Number.isFinite(args.timeoutMs) ? args.timeoutMs : 30000;

    const messages = [];
    if (args.systemPrompt) messages.push({ role: "system", content: args.systemPrompt });
    messages.push({ role: "user", content: args.userPrompt });

    const body = {
        model: args.model,
        messages,
        stream: false,
        options: { num_predict: maxTokens }
    };

    const headers = { "content-type": "application/json", accept: "application/json" };
    if (args.apiKey) headers["authorization"] = "Bearer " + args.apiKey;

    const { parsed, durationMs } = await _httpCall({
        url,
        headers,
        body,
        timeoutMs,
        fetchFn,
        signal: args.signal,
        providerLabel: "Ollama"
    });

    if (!parsed || !parsed.message || typeof parsed.message.content !== "string") {
        throw new LlmHttpError("Ollama response missing message.content", { kind: "shape" });
    }
    return {
        text: parsed.message.content,
        usage: {
            inputTokens: Number(parsed.prompt_eval_count) || 0,
            outputTokens: Number(parsed.eval_count) || 0
        },
        model: parsed.model || args.model,
        finishReason: typeof parsed.done_reason === "string" ? parsed.done_reason : null,
        truncated: parsed.done_reason === "length",
        durationMs,
        raw: parsed
    };
}

// ---------------------------------------------------------------------------
// Provider registry
// ---------------------------------------------------------------------------

// `defaultModel` is what an llm-analyzer with an empty Model field sends. The
// editor shows the same ids as placeholders (PROVIDER_HINTS in
// llm-analyzer.html; a test keeps the two in sync). The Anthropic id is
// undated: Anthropic serves the current snapshot behind it.
const PROVIDERS = {
    anthropic: {
        call: callAnthropic,
        defaultUrl: DEFAULT_ANTHROPIC_URL,
        defaultModel: "claude-haiku-5-5",
        needsApiKey: true,
        label: "Anthropic"
    },
    openai: {
        call: callOpenAI,
        defaultUrl: DEFAULT_OPENAI_URL,
        defaultModel: "gpt-4o-mini",
        needsApiKey: true,
        label: "OpenAI"
    },
    google: {
        call: callGoogle,
        defaultUrl: DEFAULT_GOOGLE_URL,
        defaultModel: "gemini-3.8-flash",
        needsApiKey: true,
        label: "Google (Gemini)"
    },
    ollama: {
        call: callOllama,
        defaultUrl: DEFAULT_OLLAMA_URL,
        defaultModel: "llama3.2",
        needsApiKey: false,
        label: "Ollama"
    },
    "openai-compatible": {
        call: callOpenAICompatible,
        defaultUrl: null,
        defaultModel: "llama-3.3-70b-versatile",
        needsApiKey: true,
        needsApiUrl: true,
        label: "OpenAI-compatible (Groq / Together / OpenRouter / …)"
    }
};

function getProvider(name) {
    const meta = PROVIDERS[name];
    if (!meta) {
        throw new LlmHttpError("unknown provider: " + String(name), { kind: "config" });
    }
    return meta;
}

// ---------------------------------------------------------------------------
// Prompt helpers (unchanged)
// ---------------------------------------------------------------------------

function formatStatsLine(s) {
    if (!s || typeof s !== "object") return "";
    const fmt = (n) => {
        if (!Number.isFinite(n)) return "n/a";
        return parseFloat(n.toPrecision(4)).toString();
    };
    const parts = [];
    if (Number.isFinite(s.count)) parts.push("n=" + s.count);
    if (Number.isFinite(s.mean)) parts.push("mean=" + fmt(s.mean));
    if (Number.isFinite(s.stdDev)) parts.push("stdDev=" + fmt(s.stdDev));
    if (Number.isFinite(s.min)) parts.push("min=" + fmt(s.min));
    if (Number.isFinite(s.max)) parts.push("max=" + fmt(s.max));
    if (Number.isFinite(s.range)) parts.push("range=" + fmt(s.range));
    return parts.join(" ");
}

function formatSamplesList(samples, maxValues) {
    if (!Array.isArray(samples) || samples.length === 0) return "(empty)";
    const cap = Number.isFinite(maxValues) && maxValues > 0 ? maxValues : 100;
    const used = samples.length > cap ? samples.slice(samples.length - cap) : samples;
    const head = samples.length > cap ? "(showing last " + cap + " of " + samples.length + ")\n" : "";
    return (
        head + used.map((v) => (Number.isFinite(v) ? parseFloat(v.toPrecision(6)).toString() : String(v))).join(", ")
    );
}

function _fmt4(n) {
    return Number.isFinite(n) ? parseFloat(n.toPrecision(4)).toString() : "n/a";
}

function _fmt6(n) {
    return Number.isFinite(n) ? parseFloat(n.toPrecision(6)).toString() : "n/a";
}

/**
 * Format a batch of multi-sensor records as a compact tabular block for
 * the prompt. Each row becomes one line: `t=N col1=val1 col2=val2 …`.
 * Records longer than `maxRows` are tail-trimmed (newest kept).
 *
 * @param {Array<Object>} records
 * @param {Array<string>} columns
 * @param {number} [maxRows=100]
 */
function formatRecordsTable(records, columns, maxRows) {
    if (!Array.isArray(records) || records.length === 0) return "(empty)";
    if (!Array.isArray(columns) || columns.length === 0) return "(no columns)";
    const cap = Number.isFinite(maxRows) && maxRows > 0 ? maxRows : 100;
    const offset = Math.max(0, records.length - cap);
    const used = records.slice(offset);
    const head = records.length > cap ? "(showing last " + cap + " of " + records.length + ")\n" : "";
    // Lookup by the raw key, display the sanitised name.
    const names = columns.map(sanitizeColumnName);
    const lines = used.map((r, idx) => {
        const parts = columns.map((c, i) => {
            const v = r && r[c];
            return names[i] + "=" + _fmt6(v);
        });
        return "t=" + (offset + idx + 1) + " " + parts.join(" ");
    });
    return head + lines.join("\n");
}

// Longest column name written into a prompt.
const MAX_COLUMN_NAME_LENGTH = 64;
// C0/C1 control characters plus the Unicode line/paragraph separators —
// anything that could start a new "line" inside the prompt.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * Make a record key safe to paste into a prompt: control characters and
 * newlines are removed, runs of whitespace collapse to one space, the result
 * is trimmed and capped at 64 characters. Keys come from the payload — an
 * upstream sender controls them, the operator does not.
 */
function sanitizeColumnName(name) {
    const text = String(name).replace(CONTROL_CHARS_RE, "").replace(/\s+/g, " ").trim();
    return text.length > MAX_COLUMN_NAME_LENGTH ? text.slice(0, MAX_COLUMN_NAME_LENGTH) : text;
}

/**
 * True when a key can be used as a column as-is: no control characters, not
 * empty once trimmed, within the length cap. Auto-detection drops keys that
 * fail this (they are not sensor names); explicit allowlists are the
 * operator's own text and are only sanitised for display.
 */
function isAcceptableColumnName(name) {
    if (typeof name !== "string") return false;
    CONTROL_CHARS_RE.lastIndex = 0;
    if (CONTROL_CHARS_RE.test(name)) return false;
    const trimmed = name.trim();
    return trimmed.length > 0 && trimmed.length <= MAX_COLUMN_NAME_LENGTH;
}

/**
 * Format per-column stats as a multi-line block:
 *
 *   temp:      n=30 mean=68.6 stdDev=3.6 min=64.2 max=75.9
 *   pressure:  n=30 mean=4.5  stdDev=0.0 min=4.5  max=4.5
 *
 * Column names are right-padded so values align — easier for the LLM to
 * spot anomalies across columns at a glance.
 *
 * @param {Object<string, {count,mean,stdDev,min,max,range?}>} colStats
 */
function formatPerColumnStats(colStats) {
    if (!colStats || typeof colStats !== "object") return "";
    const cols = Object.keys(colStats);
    if (cols.length === 0) return "(no columns)";
    const names = cols.map(sanitizeColumnName);
    const labelWidth = Math.min(20, Math.max(...names.map((c) => c.length)) + 1);
    const lines = cols.map((col, i) => {
        const s = colStats[col] || {};
        const parts = [
            "n=" + (Number.isFinite(s.count) ? s.count : "0"),
            "mean=" + _fmt4(s.mean),
            "stdDev=" + _fmt4(s.stdDev),
            "min=" + _fmt4(s.min),
            "max=" + _fmt4(s.max)
        ];
        return "  " + (names[i] + ":").padEnd(labelWidth + 1) + parts.join(" ");
    });
    return lines.join("\n");
}

/**
 * Parse a comma-separated list ("a, b , c") into a trimmed array of names.
 * Empty input → []. Used by the columns allowlist field.
 */
function parseCsvList(raw) {
    if (typeof raw !== "string") return [];
    return raw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

// Common timestamp/identifier field names that are numeric but rarely
// useful as a "sensor" reading. The auto-detector skips these by default
// so a typical SCADA snapshot like {timestamp, temp, pressure} doesn't
// pollute the LLM's stats with an epoch number. Operators can still
// include them via the explicit columns allowlist.
const DEFAULT_SKIP_FIELDS = new Set(["timestamp", "time", "ts", "_ts", "epoch", "datetime", "date", "id", "_id"]);

/**
 * Auto-detect numeric columns in a record. A column is numeric if its value
 * is a finite number, OR a string that parses to a finite number. Used when
 * the operator hasn't supplied a `columns` allowlist — the FIRST record
 * received establishes the column set, and subsequent records use the same.
 *
 * Common timestamp/identifier names (`timestamp`, `time`, `id`, …) are
 * skipped by default so a SCADA snapshot doesn't accidentally include an
 * epoch number as a "sensor".
 *
 * Keys that could not be written into a prompt as they are — control
 * characters or newlines, empty, longer than 64 characters — are skipped
 * too: the detected names are pasted into every prompt for the node's
 * lifetime, and they come from whoever sends the payload.
 */
function detectNumericColumns(record, opts) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return [];
    const skipDefault = !opts || opts.skipDefaultTimestamps !== false;
    const extraSkip = opts && Array.isArray(opts.skip) ? new Set(opts.skip) : null;
    const cols = [];
    for (const [k, v] of Object.entries(record)) {
        if (!isAcceptableColumnName(k)) continue;
        const lower = k.toLowerCase();
        if (skipDefault && DEFAULT_SKIP_FIELDS.has(lower)) continue;
        if (extraSkip && extraSkip.has(k)) continue;
        if (typeof v === "number" && Number.isFinite(v)) {
            cols.push(k);
        } else if (typeof v === "string" && !isIsoDateLike(v)) {
            // Date-shaped strings ("2024-05-01T…") would parse as 2024.
            const n = parseFloat(v);
            if (Number.isFinite(n)) cols.push(k);
        }
    }
    return cols;
}

function fillTemplate(template, vars) {
    if (typeof template !== "string") return "";
    return template.replace(/\{(\w+)\}/g, (whole, key) => {
        return Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : whole;
    });
}

/**
 * Try hard to find a JSON object inside an LLM response. LLMs often wrap
 * the JSON in prose ("Here's the result: { … }") or in a fenced block
 * (```json\n{ … }\n```). We try, in order:
 *
 *   1. Direct `JSON.parse(text)` — works when the model behaved.
 *   2. Strip a markdown fence (```...``` or ```json...```) and parse the inside.
 *   3. Scan the balanced `{...}` / `[...]` spans in the prose, in order,
 *      skipping spans that do not parse: the first one that parses to an
 *      object wins; only if no object parses, the first parseable array
 *      (at most MAX_JSON_CANDIDATES opening brackets are tried).
 *      Prose such as "the last readings [65, 66, 91] look like this:
 *      {"anomaly": true}" yields the object, not the readings, and
 *      "The value {x} is odd. {...}" gets past the unparseable "{x}".
 *
 * Returns `{ ok: true, value }` on success, `{ ok: false, reason }` on
 * failure. The caller decides whether to surface as `node.error()` or
 * fall back to text mode.
 */
function extractJson(text) {
    if (typeof text !== "string" || text.length === 0) {
        return { ok: false, reason: "empty response" };
    }
    const trimmed = text.trim();

    // 1. Direct parse — also covers a response that is entirely an array.
    try {
        return { ok: true, value: JSON.parse(trimmed) };
    } catch (_) {
        /* fall through */
    }

    // 2. Markdown fence: ```json\n…\n``` or ```\n…\n```.
    const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (fence && fence[1]) {
        try {
            return { ok: true, value: JSON.parse(fence[1].trim()) };
        } catch (_) {
            /* fall through */
        }
    }

    // 3. Balanced spans embedded in prose. A brace/bracket matcher with a
    // scan that respects strings — good enough for typical LLM output.
    // A span that parses is skipped as a whole (the objects inside a parsed
    // array belong to that array); after one that does not parse, or an
    // opening bracket that never closes, the scan goes on from the next
    // opening bracket — "{x} … {"a": 1}" or "[see {"a": 1}" still find the
    // object.
    let firstArray;
    let foundArray = false;
    let from = 0;
    for (let attempts = 0; attempts < MAX_JSON_CANDIDATES; attempts++) {
        const startIdx = _nextOpening(trimmed, from);
        if (startIdx < 0) break;
        const end = _matchingClose(trimmed, startIdx);
        let value;
        let parsed = false;
        if (end >= 0) {
            try {
                value = JSON.parse(trimmed.slice(startIdx, end + 1));
                parsed = true;
            } catch (_) {
                parsed = false;
            }
        }
        if (parsed && value !== null && typeof value === "object" && !Array.isArray(value)) {
            return { ok: true, value };
        }
        if (parsed && !foundArray && Array.isArray(value)) {
            firstArray = value;
            foundArray = true;
        }
        from = parsed ? end + 1 : startIdx + 1;
    }
    if (foundArray) return { ok: true, value: firstArray };

    return { ok: false, reason: "no parseable JSON in response" };
}

// Upper bound on the opening brackets step 3 tries, so a pathological
// response ("{{{{…" or thousands of bracketed notes) cannot turn one
// extraction into a quadratic scan / thousands of JSON.parse calls.
const MAX_JSON_CANDIDATES = 200;

function _nextOpening(s, from) {
    const obj = s.indexOf("{", from);
    const arr = s.indexOf("[", from);
    if (obj < 0) return arr;
    if (arr < 0) return obj;
    return Math.min(obj, arr);
}

// Index of the bracket closing the one at `startIdx`, or -1. Brackets inside
// JSON strings are ignored; a mismatched closer ends the attempt.
function _matchingClose(s, startIdx) {
    const stack = [];
    let inStr = false;
    let escaped = false;
    for (let i = startIdx; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            if (escaped) {
                escaped = false;
            } else if (c === "\\") {
                escaped = true;
            } else if (c === '"') {
                inStr = false;
            }
            continue;
        }
        if (c === '"') {
            inStr = true;
        } else if (c === "{" || c === "[") {
            stack.push(c === "{" ? "}" : "]");
        } else if (c === "}" || c === "]") {
            if (stack.pop() !== c) return -1;
            if (stack.length === 0) return i;
        }
    }
    return -1;
}

/**
 * Look up a dot-notated path inside a nested object. Numeric segments are
 * treated as array indices, so `"anomalies.0"` works on `{anomalies:[…]}`.
 *
 * Returns `undefined` if any segment misses; the caller treats this as
 * "field not found" and surfaces an error rather than silently sending
 * `undefined` downstream.
 */
function getNestedField(obj, path) {
    if (typeof path !== "string" || path.length === 0) return obj;
    let cur = obj;
    const parts = path.split(".");
    for (const part of parts) {
        if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
        const key = /^\d+$/.test(part) ? parseInt(part, 10) : part;
        cur = cur[key];
    }
    return cur;
}

/**
 * Build the JSON-mode addendum that gets appended to the system prompt.
 * The example schema is shown verbatim — operators write a concrete
 * example object and we ask the LLM to mirror its shape.
 */
function buildJsonInstruction(schemaText) {
    const safe = (typeof schemaText === "string" ? schemaText : "").trim();
    if (safe.length === 0) {
        return (
            "\n\nYou MUST respond with a single valid JSON object. " +
            "Do not include any prose, markdown, or text outside of the JSON."
        );
    }
    return (
        "\n\nYou MUST respond with a single JSON object that matches the " +
        "structure of this example (same field names, same types). Fill " +
        "the values based on your analysis of the data. Do not include " +
        "any prose, markdown, or text before or after the JSON.\n\n" +
        "Example structure:\n" +
        safe
    );
}

module.exports = {
    callAnthropic,
    callOpenAI,
    callGoogle,
    callOllama,
    callOpenAICompatible,
    PROVIDERS,
    getProvider,
    formatStatsLine,
    formatSamplesList,
    formatRecordsTable,
    formatPerColumnStats,
    parseCsvList,
    detectNumericColumns,
    sanitizeColumnName,
    isAcceptableColumnName,
    MAX_COLUMN_NAME_LENGTH,
    fillTemplate,
    extractJson,
    getNestedField,
    buildJsonInstruction,
    LlmHttpError,
    isRetryableError,
    parseRetryAfter,
    parseHttpUrl,
    isSameOrigin,
    DEFAULT_ANTHROPIC_URL,
    DEFAULT_OPENAI_URL,
    DEFAULT_GOOGLE_URL,
    DEFAULT_OLLAMA_URL
};
