module.exports = function (RED) {
    "use strict";

    // Upper bound for the sliding window. Every sample touches the live window,
    // so the ceiling is a usability guard, not a formality — the old 1_000_000
    // let a single message cost a million-element pass.
    const MAX_WINDOW_SIZE = 100000;

    // Admin-route auth guard (Node-RED does not apply adminAuth to httpAdmin routes)
    const { needsPermission } = require("./utils/admin-auth");

    const fs = require("fs");
    const path = require("path");
    const zlib = require("zlib");
    const { Readable } = require("stream");
    const { pipeline } = require("stream/promises");

    const { clampInt, clampFloat, isIsoDateLike } = require("./utils/config-validator");
    const { validatePath, assertPath } = require("./utils/path-validator");

    // Rows per chunk when streaming an export to disk. Exports are written
    // through a stream so a large buffer never has to exist as one string.
    const EXPORT_CHUNK_ROWS = 2000;
    // Backoff after a failed auto-save: base * 2^(failures-1), capped.
    const AUTOSAVE_RETRY_BASE_MS = 5000;
    const AUTOSAVE_RETRY_MAX_MS = 5 * 60 * 1000;

    // Optional S3 support
    let S3Client = null;
    let PutObjectCommand = null;
    try {
        const awsSdk = require("@aws-sdk/client-s3");
        S3Client = awsSdk.S3Client;
        PutObjectCommand = awsSdk.PutObjectCommand;
    } catch (err) {
        // S3 not available - optional dependency
    }

    // Data directory relative to Node-RED userDir
    function getDataDir(RED) {
        return path.join(RED.settings.userDir || process.cwd(), "training-data");
    }

    // Directories a training-data path may resolve into: the data dir itself
    // and, when userDir is reached through a symlink, its real location (the
    // path validator compares real paths for files that already exist).
    function getAllowedBases(RED) {
        const dataDir = getDataDir(RED);
        const bases = [dataDir];
        try {
            if (fs.existsSync(dataDir)) {
                const real = fs.realpathSync(dataDir);
                if (real !== dataDir) bases.push(real);
            }
        } catch (err) {
            // fall back to the lexical base only
        }
        return bases;
    }

    // SECURITY: every path this node hands to `fs` goes through here. Throws
    // (EPATHFORBIDDEN) if it would resolve outside the training-data directory.
    function safeDataPath(RED, candidate) {
        return assertPath(candidate, { allowedBases: getAllowedBases(RED), base: getDataDir(RED) });
    }

    // RFC 4180 quoting: a label or feature name containing a comma, quote or
    // newline must not shift the columns of every row after it. String cells
    // that a spreadsheet would evaluate as a formula (leading = + - @, tab or
    // CR — the DDE / CSV-injection shapes) get a leading apostrophe; numbers
    // and plain numeric strings ("-1", "+3.5") are left alone, as they stay
    // numbers in a spreadsheet. Labels and feature names come from the
    // message, so the file an operator opens in Excel is attacker-writable.
    function csvCell(value) {
        if (value === null || value === undefined) return "";
        let text = String(value);
        if (typeof value === "string" && /^[=+\-@\t\r]/.test(text) && !Number.isFinite(Number(text))) {
            text = "'" + text;
        }
        return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
    }

    // Distinct label strings remembered for the metadata file. A device that
    // labels with ids would otherwise grow the set without bound.
    const MAX_LABEL_CLASSES = 10000;

    // The editor stores the split as three percentages (splitTrain / splitVal
    // / splitTest); a `splitRatio` object ({train,val,test} as 0..1 fractions)
    // is accepted too and wins when present. Previously only `splitRatio` was
    // read — which the editor never saves — so every flow silently got 80/10/10.
    //
    // The three parts are scaled so they add up to 1: 70/20/0 means 7:2:0
    // (77.8 % / 22.2 % / 0 %), not "the missing 10 % go to test". `sum` is
    // the configured total (1 = already consistent) so the node can say so.
    // All three 0 means "no split": everything goes to train.
    function normalizeSplitRatio(config) {
        const fallback = { train: 0.8, val: 0.1, test: 0.1 };
        const raw = config.splitRatio;
        let ratio;
        if (raw && typeof raw === "object") {
            ratio = {
                train: clampFloat(raw.train, 0, 1, fallback.train),
                val: clampFloat(raw.val, 0, 1, fallback.val),
                test: clampFloat(raw.test, 0, 1, fallback.test)
            };
        } else {
            ratio = {
                train: clampFloat(config.splitTrain, 0, 100, fallback.train * 100) / 100,
                val: clampFloat(config.splitVal, 0, 100, fallback.val * 100) / 100,
                test: clampFloat(config.splitTest, 0, 100, fallback.test * 100) / 100
            };
        }
        const sum = ratio.train + ratio.val + ratio.test;
        if (!(sum > 0)) return { train: 1, val: 0, test: 0, sum: 0 };
        return { train: ratio.train / sum, val: ratio.val / sum, test: ratio.test / sum, sum: sum };
    }

    /**
     * Training Data Collector Node
     * Collects sensor data in formats suitable for ML training
     */
    function TrainingDataCollectorNode(config) {
        RED.nodes.createNode(this, config);
        const node = this;

        // ========================================
        // Configuration
        // ========================================

        // Dataset settings
        // SECURITY: datasetName is used to build filenames; strip any path
        // components and traversal sequences so it can never escape the output dir.
        this.datasetName =
            path
                .basename(config.datasetName || "dataset")
                .replace(/[^a-zA-Z0-9._-]/g, "_")
                .replace(/^\.+/, "") || "dataset";
        this.outputPath = config.outputPath || ""; // Relative to userDir/training-data
        this.mode = config.mode || "batch"; // streaming, batch, timeseries
        this.autoSave = config.autoSave !== false;

        // Feature configuration
        this.featureSource = config.featureSource || "payload"; // payload, payload.features, custom
        this.featureFields = config.featureFields
            ? Array.isArray(config.featureFields)
                ? config.featureFields
                : config.featureFields
                      .split(",")
                      .map((s) => s.trim())
                      .filter((s) => s)
            : [];
        this.includeTimestamp = config.includeTimestamp !== false;
        this.timestampFormat = config.timestampFormat || "iso"; // iso, unix, unix_ms

        // Label configuration
        this.labelMode = config.labelMode || "manual"; // manual, fromMessage, rul, unlabeled
        this.labelField = config.labelField || "label";
        this.severityField = config.severityField || "severity";
        this.rulStartValue = clampFloat(config.rulStartValue, 0, 1e12, 100);
        this.rulUnit = config.rulUnit || "samples"; // samples, seconds, hours, days
        this.defaultLabel = config.defaultLabel || "normal";

        // Payload keys never auto-detected as features (featureSource
        // "payload"): the export's own label / severity / timestamp columns,
        // plus the payload key a "payload.<key>" label or severity field
        // points at.
        const nonFeatureKeys = new Set(["label", "severity", "timestamp"]);
        [this.labelField, this.severityField].forEach(function (field) {
            const parts = String(field).split(".");
            if (parts[0] === "payload" && parts[1]) nonFeatureKeys.add(parts[1]);
        });

        // Buffer settings
        this.bufferSize = clampInt(config.bufferSize, 1, 10000000, 1000);
        this.windowSize = clampInt(config.windowSize, 2, MAX_WINDOW_SIZE, 100); // For timeseries mode
        this.windowOverlap = clampInt(config.windowOverlap, 0, 99, 50); // Percent
        this.flushOnDeploy = config.flushOnDeploy !== false;

        // Export settings
        this.exportFormat = config.exportFormat || "csv"; // csv, jsonl, json
        this.compressionEnabled = config.compressionEnabled !== false;
        this.compressionThreshold = clampInt(config.compressionThreshold, 1, 100000000, 10000); // Samples before compression
        this.splitRatio = normalizeSplitRatio(config);
        if (Math.abs(this.splitRatio.sum - 1) > 1e-6) {
            const pct = (r) => Math.round(r * 1000) / 10 + "%";
            node.warn(
                this.splitRatio.sum > 0
                    ? "Train/val/test split adds up to " +
                          pct(this.splitRatio.sum) +
                          ", scaled to " +
                          pct(this.splitRatio.train) +
                          " / " +
                          pct(this.splitRatio.val) +
                          " / " +
                          pct(this.splitRatio.test)
                    : "Train/val/test split is 0/0/0; every sample goes to a single train file"
            );
        }
        this.shuffleOnExport = config.shuffleOnExport !== false;
        this.includeMetadata = config.includeMetadata !== false;

        // Disk-usage limits. Both default to 0 (= unlimited) when the key is
        // absent, so flows saved before these options existed behave as before.
        // maxStreamFileMB: rotate <dataset>_stream.jsonl once it reaches this size.
        // maxFiles: keep at most this many exported/rotated files of this dataset.
        this.maxStreamFileMB = clampFloat(config.maxStreamFileMB, 0, 1000000, 0);
        this.maxFiles = clampInt(config.maxFiles, 0, 1000000, 0);

        // S3 settings
        this.s3Enabled = config.s3Enabled === true;
        this.s3Bucket = config.s3Bucket || "";
        this.s3Prefix = config.s3Prefix || "training-data/";
        this.s3Region = config.s3Region || "eu-central-1";
        // SECURITY: S3 keys live in Node-RED credentials (encrypted, never part
        // of a flow export). Resolution order: node credentials → the
        // AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY environment variables →
        // the AWS SDK default chain (shared config, IAM role, IRSA, …).
        const credentials = node.credentials || {};
        const credAccessKeyId = typeof credentials.s3AccessKeyId === "string" ? credentials.s3AccessKeyId.trim() : "";
        const credSecretAccessKey =
            typeof credentials.s3SecretAccessKey === "string" ? credentials.s3SecretAccessKey.trim() : "";
        const useNodeCredentials = credAccessKeyId.length > 0 && credSecretAccessKey.length > 0;
        const s3AccessKeyId = useNodeCredentials ? credAccessKeyId : process.env.AWS_ACCESS_KEY_ID || "";
        const s3SecretAccessKey = useNodeCredentials ? credSecretAccessKey : process.env.AWS_SECRET_ACCESS_KEY || "";

        // Keys saved by an older version of the editor sit in the flow file in
        // plain text. They were never used and still are not.
        if (config.s3AccessKeyId || config.s3SecretAccessKey) {
            node.warn(
                "S3 credentials stored in the node config (plain text in flows.json) are ignored. Open the node, " +
                    "re-enter them in the credential fields and deploy — or use the AWS_ACCESS_KEY_ID / " +
                    "AWS_SECRET_ACCESS_KEY environment variables."
            );
        }

        // Data quality settings
        this.validateData = config.validateData !== false;

        // ========================================
        // State
        // ========================================

        this.dataBuffer = [];
        this.featureNames = [];
        this.labelClasses = new Set();
        this.statistics = {};
        this.sampleCount = 0;
        this.sessionStart = Date.now();
        this.isPaused = false;
        this.currentRul = this.rulStartValue;
        this.lastTimestamp = null;

        // Time-series window state
        this.windowBuffer = [];
        this.windowLabels = [];

        // S3 client
        this.s3Client = null;
        if (this.s3Enabled && !S3Client) {
            node.warn("S3 upload enabled but @aws-sdk/client-s3 not installed. Run: npm install @aws-sdk/client-s3");
        } else if (this.s3Enabled && !this.s3Bucket) {
            node.warn("S3 upload enabled but no bucket configured — nothing will be uploaded.");
        } else if (this.s3Enabled) {
            try {
                const clientConfig = { region: this.s3Region };
                if (s3AccessKeyId && s3SecretAccessKey) {
                    clientConfig.credentials = { accessKeyId: s3AccessKeyId, secretAccessKey: s3SecretAccessKey };
                    node.log(
                        "S3 client initialized for bucket: " +
                            this.s3Bucket +
                            " (" +
                            (useNodeCredentials ? "node credentials" : "environment credentials") +
                            ")"
                    );
                } else {
                    // No explicit keys: let the SDK resolve them (IAM role,
                    // shared config, …). A failure surfaces on the first upload.
                    node.log("S3 client initialized for bucket: " + this.s3Bucket + " (AWS default credential chain)");
                }
                this.s3Client = new S3Client(clientConfig);
            } catch (err) {
                node.warn("Failed to initialize S3 client: " + err.message);
            }
        }

        // Export / auto-save bookkeeping.
        // exportChain serialises exports so two never write at the same time.
        let exportChain = Promise.resolve();
        let lastExportStamp = "";
        let exportSeq = 0;
        let autoSaveFailures = 0;
        let autoSaveNotBefore = 0;
        // Streaming mode: appends are chained so lines land in arrival order,
        // and the file size is tracked for rotation (null = not measured yet).
        let streamChain = Promise.resolve();
        let streamBytes = null;
        let streamWarned = false;

        // Initial status
        updateStatus();

        // ========================================
        // Helper Functions
        // ========================================

        function updateStatus() {
            if (Date.now() < autoSaveNotBefore) {
                node.status({
                    fill: "red",
                    shape: "ring",
                    text:
                        "export failed - retry in " +
                        Math.ceil((autoSaveNotBefore - Date.now()) / 1000) +
                        "s - " +
                        node.dataBuffer.length +
                        " buffered"
                });
            } else if (node.isPaused) {
                node.status({ fill: "yellow", shape: "ring", text: "paused - " + node.dataBuffer.length + " samples" });
            } else if (node.mode === "streaming") {
                // The in-memory buffer is only a rolling window here; it being
                // "full" is the normal state, not a pending export.
                node.status({ fill: "green", shape: "dot", text: "streaming - " + node.sampleCount + " samples" });
            } else if (node.dataBuffer.length >= node.bufferSize) {
                node.status({ fill: "yellow", shape: "dot", text: "buffer full - " + node.dataBuffer.length });
            } else {
                const classInfo = node.labelClasses.size > 0 ? " | " + node.labelClasses.size + " classes" : "";
                node.status({
                    fill: "green",
                    shape: "dot",
                    text: node.dataBuffer.length + "/" + node.bufferSize + classInfo
                });
            }
        }

        // Without autoSave, batch/timeseries collection would grow without
        // bound and eventually OOM a long-running flow. Allow headroom up to
        // 2x bufferSize, then drop the oldest samples — loudly, so the
        // operator knows data is being lost and can export or enable autoSave.
        let bufferCapWarned = false;
        // One warning when the label-class set hits MAX_LABEL_CLASSES.
        let labelClassesCapWarned = false;
        function enforceBufferCap() {
            const hardCap = node.bufferSize * 2;
            if (node.dataBuffer.length <= hardCap) return;
            while (node.dataBuffer.length > hardCap) {
                node.dataBuffer.shift();
            }
            if (!bufferCapWarned) {
                bufferCapWarned = true;
                node.warn(
                    "training-data-collector: buffer exceeded 2x bufferSize (" +
                        hardCap +
                        "); dropping oldest samples. Export the data or enable autoSave."
                );
            }
        }

        function sanitizePath(inputPath) {
            // SECURITY: Prevent path traversal attacks
            // Remove any parent directory references and normalize the path
            if (!inputPath) return "";

            // Replace backslashes with forward slashes
            let normalized = inputPath.replace(/\\/g, "/");

            // Remove any parent directory references (..)
            normalized = normalized.replace(/\.\./g, "");

            // Remove leading slashes (prevent absolute paths)
            normalized = normalized.replace(/^\/+/, "");

            // Remove any remaining dangerous characters
            normalized = normalized.replace(/[<>:"|?*]/g, "");

            // Split, filter empty parts and rejoin
            const parts = normalized.split("/").filter(function (part) {
                return part && part !== "." && part !== "..";
            });

            return parts.join(path.sep);
        }

        function getOutputDir() {
            const baseDir = getDataDir(RED);
            if (node.outputPath) {
                const sanitized = sanitizePath(node.outputPath);
                if (sanitized) {
                    // SECURITY: the resolved path must stay inside baseDir
                    // (path-validator also rejects symlinks pointing out of it).
                    const checked = validatePath(path.join(baseDir, sanitized), {
                        allowedBases: getAllowedBases(RED),
                        base: baseDir
                    });
                    if (!checked.ok) {
                        node.warn("Output path rejected (" + checked.reason + "). Using base directory.");
                        return baseDir;
                    }
                    return checked.resolved;
                }
            }
            return baseDir;
        }

        function ensureOutputDir() {
            const dir = getOutputDir();
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
            return dir;
        }

        function formatTimestamp(date) {
            switch (node.timestampFormat) {
                case "unix":
                    return Math.floor(date.getTime() / 1000);
                case "unix_ms":
                    return date.getTime();
                case "iso":
                default:
                    return date.toISOString();
            }
        }

        // Short, never-throwing rendering of a value for a warning:
        // JSON.stringify returns undefined for undefined / functions and
        // throws for BigInt or circular objects.
        function previewValue(v) {
            let text;
            try {
                text = JSON.stringify(v);
            } catch (err) {
                text = undefined;
            }
            if (typeof text !== "string") {
                try {
                    text = String(v);
                } catch (err) {
                    text = typeof v;
                }
            }
            return text.substring(0, 50);
        }

        let parseWarned = false;
        function safeParseFloat(v, fieldName) {
            // A date-shaped string is not a number, even though parseFloat
            // would read "2024-05-01" as 2024.
            const parsed = isIsoDateLike(v) ? NaN : parseFloat(v);
            if (isNaN(parsed)) {
                if (!parseWarned) {
                    node.warn(
                        "Non-numeric value in training data" +
                            (fieldName ? " (field: " + fieldName + ")" : "") +
                            ": " +
                            previewValue(v) +
                            " — replaced with 0"
                    );
                    parseWarned = true;
                }
                return 0;
            }
            return parsed;
        }

        function extractFeatures(msg) {
            const features = {};
            let values = [];

            if (node.featureSource === "custom" && node.featureFields.length > 0) {
                // Extract specific fields
                node.featureFields.forEach(function (field) {
                    const value = getNestedValue(msg, field);
                    if (value !== undefined && value !== null) {
                        features[field] = safeParseFloat(value, field);
                        values.push(features[field]);
                    }
                });
            } else if (node.featureSource === "payload.features") {
                // Features are in msg.payload.features
                const featData = msg.payload && msg.payload.features;
                if (Array.isArray(featData)) {
                    values = featData.map(function (v, i) {
                        return safeParseFloat(v, "feature_" + i);
                    });
                    featData.forEach(function (v, i) {
                        features["feature_" + i] = safeParseFloat(v, "feature_" + i);
                    });
                } else if (featData && typeof featData === "object") {
                    Object.keys(featData).forEach(function (key) {
                        features[key] = safeParseFloat(featData[key], key);
                        values.push(features[key]);
                    });
                }
            } else {
                // Features are directly in payload
                if (Array.isArray(msg.payload)) {
                    values = msg.payload.map(function (v, i) {
                        return safeParseFloat(v, "feature_" + i);
                    });
                    msg.payload.forEach(function (v, i) {
                        features["feature_" + i] = safeParseFloat(v, "feature_" + i);
                    });
                } else if (typeof msg.payload === "object" && msg.payload !== null) {
                    Object.keys(msg.payload).forEach(function (key) {
                        // The label, the severity and a timestamp are not
                        // features: collecting them leaks the target into the
                        // inputs and duplicates the label/severity/timestamp
                        // columns of the export.
                        if (nonFeatureKeys.has(key)) return;
                        const val = msg.payload[key];
                        if (
                            typeof val === "number" ||
                            (typeof val === "string" && !isIsoDateLike(val) && !isNaN(parseFloat(val)))
                        ) {
                            features[key] = safeParseFloat(val, key);
                            values.push(features[key]);
                        }
                    });
                } else if (typeof msg.payload === "number") {
                    features["value"] = msg.payload;
                    values.push(msg.payload);
                }
            }

            // Update feature names if not set
            if (node.featureNames.length === 0 && Object.keys(features).length > 0) {
                node.featureNames = Object.keys(features);
            }

            return { features: features, values: values };
        }

        function getNestedValue(obj, path) {
            const parts = path.split(".");
            let current = obj;
            for (let i = 0; i < parts.length; i++) {
                if (current === undefined || current === null) return undefined;
                current = current[parts[i]];
            }
            return current;
        }

        function extractLabel(msg) {
            switch (node.labelMode) {
                case "fromMessage": {
                    // Get label from message field
                    let label = getNestedValue(msg, node.labelField);
                    if (label === undefined || label === null) {
                        // Try common fields
                        label =
                            msg.label ||
                            msg.class ||
                            msg.category ||
                            (msg.isAnomaly ? "anomaly" : null) ||
                            (msg.anomaly && msg.anomaly.isAnomaly ? "anomaly" : null);
                    }
                    return label !== undefined && label !== null ? String(label) : node.defaultLabel;
                }

                case "rul":
                    // Return current RUL value
                    return node.currentRul;

                case "unlabeled":
                    return null;

                case "manual":
                default:
                    // Use default label or msg.label if provided
                    return msg.label !== undefined ? String(msg.label) : node.defaultLabel;
            }
        }

        function extractSeverity(msg) {
            let severity = getNestedValue(msg, node.severityField);
            if (severity === undefined || severity === null) {
                severity = msg.severity || msg.score || (msg.anomaly && msg.anomaly.severity) || 0;
            }
            return parseFloat(severity) || 0;
        }

        function updateRul(_msg) {
            if (node.labelMode !== "rul") return;

            switch (node.rulUnit) {
                case "samples":
                    node.currentRul = Math.max(0, node.currentRul - 1);
                    break;
                case "seconds":
                    if (node.lastTimestamp) {
                        const elapsed = (Date.now() - node.lastTimestamp) / 1000;
                        node.currentRul = Math.max(0, node.currentRul - elapsed);
                    }
                    break;
                case "hours":
                    if (node.lastTimestamp) {
                        const elapsed = (Date.now() - node.lastTimestamp) / 3600000;
                        node.currentRul = Math.max(0, node.currentRul - elapsed);
                    }
                    break;
                case "days":
                    if (node.lastTimestamp) {
                        const elapsed = (Date.now() - node.lastTimestamp) / 86400000;
                        node.currentRul = Math.max(0, node.currentRul - elapsed);
                    }
                    break;
            }
            node.lastTimestamp = Date.now();
        }

        function validateSample(features, values) {
            if (!node.validateData) return { valid: true };

            const issues = [];

            // Check for NaN/Infinity
            for (let i = 0; i < values.length; i++) {
                if (isNaN(values[i]) || !isFinite(values[i])) {
                    issues.push("Invalid value at index " + i);
                }
            }

            // Check feature count consistency
            if (node.featureNames.length > 0 && values.length !== node.featureNames.length) {
                issues.push("Feature count mismatch: expected " + node.featureNames.length + ", got " + values.length);
            }

            return {
                valid: issues.length === 0,
                issues: issues
            };
        }

        function updateStatistics(features) {
            Object.keys(features).forEach(function (key) {
                const value = features[key];

                if (!node.statistics[key]) {
                    node.statistics[key] = {
                        count: 0,
                        sum: 0,
                        sumSquares: 0,
                        min: Infinity,
                        max: -Infinity
                    };
                }

                const stats = node.statistics[key];
                stats.count++;
                stats.sum += value;
                stats.sumSquares += value * value;
                stats.min = Math.min(stats.min, value);
                stats.max = Math.max(stats.max, value);
            });
        }

        function getStatisticsSummary() {
            const summary = {};

            Object.keys(node.statistics).forEach(function (key) {
                const stats = node.statistics[key];
                const mean = stats.sum / stats.count;
                const variance = stats.sumSquares / stats.count - mean * mean;
                const std = Math.sqrt(Math.max(0, variance));

                summary[key] = {
                    count: stats.count,
                    mean: mean,
                    std: std,
                    min: stats.min,
                    max: stats.max
                };
            });

            return summary;
        }

        function getLabelDistribution(data) {
            const distribution = {};
            (data || node.dataBuffer).forEach(function (sample) {
                const label = sample.label;
                if (label !== null && label !== undefined) {
                    distribution[label] = (distribution[label] || 0) + 1;
                }
            });
            return distribution;
        }

        function shuffleArray(array) {
            const result = array.slice();
            for (let i = result.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                const temp = result[i];
                result[i] = result[j];
                result[j] = temp;
            }
            return result;
        }

        function splitData(data, ratio) {
            const shuffled = node.shuffleOnExport ? shuffleArray(data) : data;
            const total = shuffled.length;

            // Train and val are rounded down; the rounding remainder goes to
            // test — but only when test is part of the split at all, otherwise
            // to train. (The epsilon keeps e.g. 100 * 0.29 = 28.999… at 29.)
            const trainSize = Math.floor(total * ratio.train + 1e-9);
            let valSize = Math.floor(total * ratio.val + 1e-9);
            let trainEnd = trainSize;
            if (!(ratio.test > 0)) {
                if (ratio.train > 0) trainEnd = total - valSize;
                else valSize = total - trainSize;
            }

            return {
                train: shuffled.slice(0, trainEnd),
                val: shuffled.slice(trainEnd, trainEnd + valSize),
                test: shuffled.slice(trainEnd + valSize)
            };
        }

        // ========================================
        // Export Functions
        // ========================================

        // Unique per-export file stem. Millisecond resolution plus a sequence
        // number for exports landing in the same millisecond — a second-
        // resolution name let fast auto-saves overwrite one another.
        function nextExportStem() {
            const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
            if (stamp === lastExportStamp) {
                exportSeq++;
            } else {
                lastExportStamp = stamp;
                exportSeq = 0;
            }
            return node.datasetName + "_" + stamp + (exportSeq > 0 ? "_" + exportSeq : "");
        }

        // Stream `chunks` (an iterable of strings) to `filePath`, gzipped when
        // asked. Written to a .part file first and renamed, so a failed export
        // never leaves a truncated dataset behind. Returns the final path.
        async function writeChunks(filePath, chunks, compress) {
            const target = safeDataPath(RED, compress ? filePath + ".gz" : filePath);
            const partial = safeDataPath(RED, target + ".part");
            const stages = [Readable.from(chunks, { objectMode: false })];
            if (compress) stages.push(zlib.createGzip());
            stages.push(fs.createWriteStream(partial));
            try {
                await pipeline(stages);
                await fs.promises.rename(partial, target);
            } catch (err) {
                fs.promises.unlink(partial).catch(function () {});
                throw err;
            }
            return target;
        }

        function shouldCompress(data) {
            return node.compressionEnabled && data.length >= node.compressionThreshold;
        }

        // Time-series samples carry a window: an array of per-step value arrays.
        function isWindowSample(sample) {
            return !!sample && Array.isArray(sample.features);
        }

        function* csvChunks(data) {
            const windowed = isWindowSample(data[0]);
            let headers = node.includeTimestamp ? ["timestamp"] : [];
            let steps = 0;
            let width = 0;
            if (windowed) {
                // One row per window, flattened step by step: t0_a, t0_b, t1_a, …
                steps = data.reduce(function (m, s) {
                    return Math.max(m, isWindowSample(s) ? s.features.length : 0);
                }, 0);
                width = node.featureNames.length || (data[0].features[0] ? data[0].features[0].length : 0);
                for (let t = 0; t < steps; t++) {
                    for (let j = 0; j < width; j++) {
                        headers.push("t" + t + "_" + (node.featureNames[j] || "feature_" + j));
                    }
                }
            } else {
                headers = headers.concat(node.featureNames);
            }
            if (node.labelMode !== "unlabeled") {
                headers.push("label");
                headers.push("severity");
            }
            yield headers.map(csvCell).join(",") + "\n";

            let lines = [];
            for (const sample of data) {
                const row = [];
                if (node.includeTimestamp) {
                    row.push(sample.timestamp);
                }
                if (windowed) {
                    const win = isWindowSample(sample) ? sample.features : [];
                    for (let t = 0; t < steps; t++) {
                        const step = Array.isArray(win[t]) ? win[t] : [];
                        for (let j = 0; j < width; j++) row.push(step[j]);
                    }
                } else {
                    node.featureNames.forEach(function (name) {
                        row.push(sample.features[name]);
                    });
                }
                if (node.labelMode !== "unlabeled") {
                    row.push(sample.label);
                    row.push(sample.severity);
                }
                lines.push(row.map(csvCell).join(","));
                if (lines.length >= EXPORT_CHUNK_ROWS) {
                    yield lines.join("\n") + "\n";
                    lines = [];
                }
            }
            if (lines.length > 0) yield lines.join("\n");
        }

        function sampleVector(sample) {
            return sample.values || (isWindowSample(sample) ? sample.features : Object.values(sample.features));
        }

        function* jsonlChunks(data) {
            let lines = [];
            for (let i = 0; i < data.length; i++) {
                const sample = data[i];
                const obj = { features: sampleVector(sample) };
                if (node.includeTimestamp) {
                    obj.timestamp = sample.timestamp;
                }
                if (node.labelMode !== "unlabeled" && sample.label !== null) {
                    obj.label = sample.label;
                }
                if (sample.severity !== undefined && sample.severity !== 0) {
                    obj.severity = sample.severity;
                }
                lines.push(JSON.stringify(obj));
                if (lines.length >= EXPORT_CHUNK_ROWS && i < data.length - 1) {
                    yield lines.join("\n") + "\n";
                    lines = [];
                }
            }
            if (lines.length > 0) yield lines.join("\n");
        }

        function* jsonChunks(data) {
            const info = {
                name: node.datasetName,
                created: new Date().toISOString(),
                samples: data.length,
                features: node.featureNames,
                classes: Array.from(node.labelClasses),
                featureDimension: node.featureNames.length,
                statistics: getStatisticsSummary()
            };
            yield '{\n  "datasetInfo": ' + JSON.stringify(info, null, 2).replace(/\n/g, "\n  ") + ',\n  "data": [\n';
            let lines = [];
            for (let i = 0; i < data.length; i++) {
                const sample = data[i];
                const obj = { x: sampleVector(sample) };
                if (node.labelMode !== "unlabeled" && sample.label !== null) {
                    obj.y = sample.label;
                }
                if (sample.severity !== undefined && sample.severity !== 0) {
                    obj.severity = sample.severity;
                }
                lines.push("    " + JSON.stringify(obj) + (i < data.length - 1 ? "," : ""));
                if (lines.length >= EXPORT_CHUNK_ROWS) {
                    yield lines.join("\n") + "\n";
                    lines = [];
                }
            }
            yield (lines.length > 0 ? lines.join("\n") + "\n" : "") + "  ]\n}";
        }

        async function exportToCSV(data, filename) {
            if (data.length === 0) return null;
            return writeChunks(path.join(ensureOutputDir(), filename), csvChunks(data), shouldCompress(data));
        }

        async function exportToJSONL(data, filename) {
            if (data.length === 0) return null;
            return writeChunks(path.join(ensureOutputDir(), filename), jsonlChunks(data), shouldCompress(data));
        }

        async function exportToJSON(data, filename) {
            if (data.length === 0) return null;
            return writeChunks(path.join(ensureOutputDir(), filename), jsonChunks(data), shouldCompress(data));
        }

        async function exportMetadata(filename, data) {
            const outputDir = ensureOutputDir();

            const metadata = {
                datasetInfo: {
                    name: node.datasetName,
                    created: new Date().toISOString(),
                    sessionStart: new Date(node.sessionStart).toISOString(),
                    totalSamples: node.sampleCount,
                    exportedSamples: data.length
                },
                features: {
                    names: node.featureNames,
                    count: node.featureNames.length,
                    statistics: getStatisticsSummary()
                },
                labels: {
                    mode: node.labelMode,
                    classes: Array.from(node.labelClasses),
                    distribution: getLabelDistribution(data)
                },
                config: {
                    mode: node.mode,
                    exportFormat: node.exportFormat,
                    windowSize: node.windowSize,
                    windowOverlap: node.windowOverlap,
                    compressionEnabled: node.compressionEnabled
                },
                dataQuality: {
                    totalCollected: node.sampleCount,
                    exported: data.length,
                    validationEnabled: node.validateData
                }
            };

            // Same .part + rename path as the datasets: a crash mid-write must
            // not leave a truncated metadata file next to a complete export.
            const filePath = safeDataPath(RED, path.join(outputDir, filename));
            const partial = safeDataPath(RED, filePath + ".part");
            try {
                await fs.promises.writeFile(partial, JSON.stringify(metadata, null, 2), "utf8");
                await fs.promises.rename(partial, filePath);
            } catch (err) {
                fs.promises.unlink(partial).catch(function () {});
                throw err;
            }

            return filePath;
        }

        async function uploadToS3(filePath, s3Key) {
            if (!node.s3Client || !node.s3Bucket) {
                throw new Error("S3 client not configured");
            }

            const fileContent = await fs.promises.readFile(safeDataPath(RED, filePath));
            let contentType = "application/octet-stream";

            if (filePath.endsWith(".csv")) contentType = "text/csv";
            else if (filePath.endsWith(".json")) contentType = "application/json";
            else if (filePath.endsWith(".jsonl")) contentType = "application/x-ndjson";
            else if (filePath.endsWith(".gz")) contentType = "application/gzip";

            const command = new PutObjectCommand({
                Bucket: node.s3Bucket,
                Key: node.s3Prefix + s3Key,
                Body: fileContent,
                ContentType: contentType
            });

            await node.s3Client.send(command);
            return "s3://" + node.s3Bucket + "/" + node.s3Prefix + s3Key;
        }

        // Retention unit of a file of this node's dataset: the export stem
        // <dataset>_<stamp>[_seq] shared by all files of one export (the
        // train / val / test splits and the metadata, .gz or not), or the stem
        // of a rotated stream file <dataset>_stream_<stamp>[_seq]. null for
        // anything else — never the live <dataset>_stream.jsonl, never another
        // dataset's files.
        const OWN_FILE_RE =
            /^((?:stream_)?(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?)(?:_(\d+))?)(?:_train|_val|_test|_metadata)?\.(?:csv|jsonl|json)(?:\.gz)?$/;
        function retentionUnit(name) {
            const prefix = node.datasetName + "_";
            if (!name.startsWith(prefix)) return null;
            const m = OWN_FILE_RE.exec(name.slice(prefix.length));
            return m ? { unit: prefix + m[1], stamp: m[2], seq: m[3] ? Number(m[3]) : 0 } : null;
        }

        // Retention: with maxFiles > 0, keep at most maxFiles exports of this
        // dataset (one export = all files sharing its stem; each rotated
        // stream file is one export of its own) and delete the oldest ones,
        // ordered by the timestamp in their name. `keepUnit` — the export
        // just written — is never deleted. Best effort — never fails an export.
        async function pruneOldFiles(keepUnit) {
            if (!(node.maxFiles > 0)) return;
            try {
                const dir = getOutputDir();
                const units = new Map();
                for (const name of await fs.promises.readdir(dir)) {
                    const own = retentionUnit(name);
                    if (!own) continue;
                    const filePath = safeDataPath(RED, path.join(dir, name));
                    const stat = await fs.promises.stat(filePath);
                    if (!stat.isFile()) continue;
                    if (!units.has(own.unit)) units.set(own.unit, Object.assign(own, { files: [] }));
                    units.get(own.unit).files.push(filePath);
                }
                if (units.size <= node.maxFiles) return;
                const candidates = Array.from(units.values())
                    .filter(function (u) {
                        return u.unit !== keepUnit;
                    })
                    .sort(function (a, b) {
                        if (a.stamp !== b.stamp) return a.stamp < b.stamp ? -1 : 1;
                        return a.seq - b.seq || (a.unit < b.unit ? -1 : 1);
                    });
                const excess = candidates.slice(0, units.size - node.maxFiles);
                let removedFiles = 0;
                for (const u of excess) {
                    for (const filePath of u.files) {
                        await fs.promises.unlink(filePath);
                        removedFiles++;
                    }
                }
                if (excess.length > 0) {
                    node.log(
                        "Retention: removed " +
                            excess.length +
                            " old export(s), " +
                            removedFiles +
                            " file(s) (maxFiles=" +
                            node.maxFiles +
                            ")"
                    );
                }
            } catch (err) {
                node.warn("Retention cleanup failed: " + err.message);
            }
        }

        // Streaming mode: append one line, in arrival order, rotating the file
        // once it would exceed maxStreamFileMB.
        function appendToStream(line) {
            streamChain = streamChain
                .then(async function () {
                    const outputDir = ensureOutputDir();
                    const streamFile = safeDataPath(RED, path.join(outputDir, node.datasetName + "_stream.jsonl"));
                    const bytes = Buffer.byteLength(line, "utf8");
                    if (streamBytes === null) {
                        try {
                            streamBytes = (await fs.promises.stat(streamFile)).size;
                        } catch (err) {
                            streamBytes = 0;
                        }
                    }
                    const limit = node.maxStreamFileMB * 1024 * 1024;
                    if (limit > 0 && streamBytes > 0 && streamBytes + bytes > limit) {
                        const rotatedStem = nextExportStem().replace(
                            node.datasetName + "_",
                            node.datasetName + "_stream_"
                        );
                        const rotated = safeDataPath(RED, path.join(outputDir, rotatedStem + ".jsonl"));
                        await fs.promises.rename(streamFile, rotated);
                        streamBytes = 0;
                        await pruneOldFiles(rotatedStem);
                    }
                    await fs.promises.appendFile(streamFile, line, "utf8");
                    streamBytes += bytes;
                    streamWarned = false;
                })
                .catch(function (err) {
                    // The size is unknown after a failure; re-measure next time.
                    streamBytes = null;
                    if (!streamWarned) {
                        streamWarned = true;
                        node.warn("Failed to append to stream file: " + err.message);
                    }
                });
        }

        // Write one batch to disk (and S3). Never throws: failures come back
        // as { success: false }.
        async function writeBatch(batch) {
            const baseFilename = nextExportStem();
            const exportedFiles = [];
            const s3Urls = [];
            const s3Errors = [];

            try {
                node.status({ fill: "yellow", shape: "dot", text: "exporting..." });

                // Split data if ratio is configured
                let splits = {};
                if (
                    node.splitRatio &&
                    (node.splitRatio.train < 1 || node.splitRatio.val > 0 || node.splitRatio.test > 0)
                ) {
                    splits = splitData(batch, node.splitRatio);
                } else {
                    splits.train = batch;
                }

                // Export each split
                for (const splitName in splits) {
                    if (splits[splitName].length === 0) continue;

                    const filename = baseFilename + (Object.keys(splits).length > 1 ? "_" + splitName : "");
                    let filePath = null;

                    switch (node.exportFormat) {
                        case "csv":
                            filePath = await exportToCSV(splits[splitName], filename + ".csv");
                            break;
                        case "jsonl":
                            filePath = await exportToJSONL(splits[splitName], filename + ".jsonl");
                            break;
                        case "json":
                            filePath = await exportToJSON(splits[splitName], filename + ".json");
                            break;
                        default:
                            filePath = await exportToCSV(splits[splitName], filename + ".csv");
                    }

                    if (filePath) {
                        exportedFiles.push(filePath);

                        // Upload to S3 if enabled
                        if (node.s3Enabled && node.s3Client) {
                            try {
                                const s3Key = path.basename(filePath);
                                const s3Url = await uploadToS3(filePath, s3Key);
                                s3Urls.push(s3Url);
                            } catch (s3Err) {
                                s3Errors.push(s3Err.message);
                                node.warn("S3 upload failed: " + s3Err.message);
                            }
                        }
                    }
                }

                // Export metadata
                if (node.includeMetadata) {
                    const metaPath = await exportMetadata(baseFilename + "_metadata.json", batch);
                    exportedFiles.push(metaPath);

                    if (node.s3Enabled && node.s3Client) {
                        try {
                            const s3Url = await uploadToS3(metaPath, path.basename(metaPath));
                            s3Urls.push(s3Url);
                        } catch (s3Err) {
                            s3Errors.push(s3Err.message);
                            node.warn("S3 metadata upload failed: " + s3Err.message);
                        }
                    }
                }

                await pruneOldFiles(baseFilename);

                const result = {
                    success: true,
                    samples: batch.length,
                    files: exportedFiles,
                    splits: {
                        train: splits.train ? splits.train.length : 0,
                        val: splits.val ? splits.val.length : 0,
                        test: splits.test ? splits.test.length : 0
                    },
                    labelDistribution: getLabelDistribution(batch),
                    statistics: getStatisticsSummary(),
                    features: node.featureNames,
                    classes: Array.from(node.labelClasses)
                };

                if (s3Urls.length > 0) {
                    result.s3Urls = s3Urls;
                }
                if (s3Errors.length > 0) {
                    result.s3Errors = s3Errors;
                }
                return result;
            } catch (err) {
                node.error("Export failed: " + err.message);
                return {
                    success: false,
                    error: err.message,
                    samples: batch.length
                };
            }
        }

        // Export the current buffer. The batch is taken out of the buffer
        // SYNCHRONOUSLY (before the first await), so samples arriving while the
        // files are being written start a fresh buffer instead of being wiped
        // by the export that finishes — and cannot trigger a second export of
        // the same data. If the write fails the batch is put back.
        function performExport(msg) {
            if (node.dataBuffer.length === 0) {
                return Promise.resolve({
                    success: false,
                    error: "No data to export",
                    samples: 0
                });
            }

            const clear = !!(msg && msg.clearAfterExport !== false);
            const batch = clear ? node.dataBuffer : node.dataBuffer.slice();
            if (clear) {
                node.dataBuffer = [];
            }

            const run = exportChain.then(function () {
                return writeBatch(batch);
            });
            exportChain = run.then(
                function () {},
                function () {}
            );
            return run.then(function (result) {
                if (!result.success && clear) {
                    node.dataBuffer = batch.concat(node.dataBuffer);
                    enforceBufferCap();
                }
                updateStatus();
                return result;
            });
        }

        // ========================================
        // Message Processing
        // ========================================

        node.on("input", async function (msg, send, done) {
            send =
                send ||
                function () {
                    node.send.apply(node, arguments);
                };
            done =
                done ||
                function (err) {
                    if (err) node.error(err, msg);
                };

            try {
                // Handle control actions
                if (msg.action) {
                    let result = null;

                    switch (msg.action) {
                        case "save":
                        case "export":
                            result = await performExport(msg);
                            send({ payload: result, topic: "export" });
                            done();
                            return;

                        case "clear":
                            node.dataBuffer = [];
                            node.windowBuffer = [];
                            node.windowLabels = [];
                            node.statistics = {};
                            node.labelClasses.clear();
                            node.sampleCount = 0;
                            node.currentRul = node.rulStartValue;
                            // Forget the locked feature schema too, otherwise a
                            // cleared collector rejects any differently shaped data.
                            node.featureNames = [];
                            bufferCapWarned = false;
                            labelClassesCapWarned = false;
                            autoSaveFailures = 0;
                            autoSaveNotBefore = 0;
                            updateStatus();
                            send({ payload: { success: true, action: "clear" }, topic: "control" });
                            done();
                            return;

                        case "stats":
                            result = {
                                samples: node.dataBuffer.length,
                                totalCollected: node.sampleCount,
                                features: node.featureNames,
                                classes: Array.from(node.labelClasses),
                                labelDistribution: getLabelDistribution(),
                                statistics: getStatisticsSummary(),
                                bufferUsage: ((node.dataBuffer.length / node.bufferSize) * 100).toFixed(1) + "%",
                                sessionDuration: Date.now() - node.sessionStart
                            };
                            send({ payload: result, topic: "stats" });
                            done();
                            return;

                        case "pause":
                            node.isPaused = true;
                            updateStatus();
                            send({ payload: { success: true, action: "pause" }, topic: "control" });
                            done();
                            return;

                        case "resume":
                            node.isPaused = false;
                            updateStatus();
                            send({ payload: { success: true, action: "resume" }, topic: "control" });
                            done();
                            return;

                        case "resetRul":
                            node.currentRul = clampFloat(msg.rulValue, 0, 1e12, node.rulStartValue);
                            send({
                                payload: { success: true, action: "resetRul", rul: node.currentRul },
                                topic: "control"
                            });
                            done();
                            return;

                        default:
                            // A control message with a typo used to fall through
                            // and be collected as a sample.
                            node.warn(
                                "Unknown msg.action '" +
                                    String(msg.action).slice(0, 40) +
                                    "' ignored (expected export, clear, stats, pause, resume or resetRul)"
                            );
                            done();
                            return;
                    }
                }

                // Skip if paused
                if (node.isPaused) {
                    done();
                    return;
                }

                // Extract features and label
                const extracted = extractFeatures(msg);
                const features = extracted.features;
                const values = extracted.values;

                if (Object.keys(features).length === 0) {
                    node.warn("No features extracted from message");
                    done();
                    return;
                }

                // Validate data
                const validation = validateSample(features, values);
                if (!validation.valid) {
                    if (node.validateData) {
                        node.warn("Invalid sample: " + validation.issues.join(", "));
                        done();
                        return;
                    }
                }

                // Update RUL if in RUL mode
                updateRul(msg);

                // Extract label
                const label = extractLabel(msg);
                const severity = extractSeverity(msg);

                // Track label classes (bounded; see MAX_LABEL_CLASSES)
                if (label !== null && label !== undefined) {
                    const labelText = String(label);
                    if (node.labelClasses.size < MAX_LABEL_CLASSES || node.labelClasses.has(labelText)) {
                        node.labelClasses.add(labelText);
                    } else if (!labelClassesCapWarned) {
                        labelClassesCapWarned = true;
                        node.warn(
                            "More than " +
                                MAX_LABEL_CLASSES +
                                " distinct labels seen; further new labels are stored with their samples " +
                                "but no longer listed in the metadata classes (is msg.label an id rather than a class?)"
                        );
                    }
                }

                // Create sample
                const sample = {
                    timestamp: formatTimestamp(new Date()),
                    features: features,
                    values: values,
                    label: label,
                    severity: severity
                };

                // Update statistics
                updateStatistics(features);
                node.sampleCount++;

                // Handle based on mode
                if (node.mode === "streaming") {
                    // Streaming mode: immediately append to file (async, ordered)
                    appendToStream(
                        JSON.stringify({
                            timestamp: sample.timestamp,
                            features: values,
                            label: label,
                            severity: severity
                        }) + "\n"
                    );
                    // Also keep the last bufferSize samples in memory (stats /
                    // an explicit "export"). Streaming writes nothing else:
                    // no auto-save and no flush on close (see below).
                    node.dataBuffer.push(sample);
                    while (node.dataBuffer.length > node.bufferSize) {
                        node.dataBuffer.shift();
                    }
                } else if (node.mode === "timeseries") {
                    // Time-series mode: collect windows
                    node.windowBuffer.push(values);
                    node.windowLabels.push(label);

                    if (node.windowBuffer.length >= node.windowSize) {
                        // Create window sample
                        const windowSample = {
                            timestamp: formatTimestamp(new Date()),
                            features: node.windowBuffer.slice(),
                            label: node.windowLabels[node.windowLabels.length - 1], // Use last label
                            severity: severity
                        };

                        node.dataBuffer.push(windowSample);
                        enforceBufferCap();

                        // Slide window with overlap
                        // Always advance by at least one step: a small window
                        // with a high overlap rounds to 0, which would never
                        // slide and grow the window without bound.
                        const slideAmount = Math.max(1, Math.floor(node.windowSize * (1 - node.windowOverlap / 100)));
                        node.windowBuffer = node.windowBuffer.slice(slideAmount);
                        node.windowLabels = node.windowLabels.slice(slideAmount);
                    }
                } else {
                    // Batch mode: collect in buffer
                    node.dataBuffer.push(sample);
                    enforceBufferCap();
                }

                // Auto-save when buffer is full. After a failed export, wait out
                // a backoff instead of re-running the whole export (and logging
                // an error) on every single incoming message. Streaming mode
                // has already written the sample to its stream file; a batch
                // export of the stats buffer would duplicate it.
                if (
                    node.autoSave &&
                    node.mode !== "streaming" &&
                    node.dataBuffer.length >= node.bufferSize &&
                    Date.now() >= autoSaveNotBefore
                ) {
                    const exportResult = await performExport({ clearAfterExport: true });
                    if (exportResult.success) {
                        autoSaveFailures = 0;
                        autoSaveNotBefore = 0;
                        node.log(
                            "Auto-saved " +
                                exportResult.samples +
                                " samples to " +
                                (exportResult.files || []).join(", ")
                        );
                    } else {
                        autoSaveFailures++;
                        autoSaveNotBefore =
                            Date.now() +
                            Math.min(AUTOSAVE_RETRY_MAX_MS, AUTOSAVE_RETRY_BASE_MS * Math.pow(2, autoSaveFailures - 1));
                    }
                }

                updateStatus();
                done();
            } catch (err) {
                node.status({ fill: "red", shape: "ring", text: "error" });
                done(err);
            }
        });

        // Cleanup on close
        node.on("close", async function (removed, done) {
            // Let queued stream appends and any running export finish first.
            await streamChain;
            await exportChain;

            // Save remaining data if configured (not in streaming mode: every
            // sample is already in the stream file).
            if (node.flushOnDeploy && node.mode !== "streaming" && node.dataBuffer.length > 0) {
                try {
                    const result = await performExport({ clearAfterExport: false });
                    if (result.success) {
                        node.log("Saved " + result.samples + " samples on close");
                    }
                } catch (err) {
                    node.warn("Failed to save on close: " + err.message);
                }
            }

            node.dataBuffer = [];
            node.windowBuffer = [];
            node.windowLabels = [];
            node.status({});

            if (done) done();
        });
    }

    RED.nodes.registerType("training-data-collector", TrainingDataCollectorNode, {
        credentials: {
            s3AccessKeyId: { type: "text" },
            s3SecretAccessKey: { type: "password" }
        }
    });

    // ========================================
    // HTTP Admin Endpoints
    // ========================================

    // Dataset files the admin routes list / serve, and how deep they look:
    // a node's outputPath puts its exports into sub-directories of the data
    // dir ("line1", "plant/line1"), so the top level alone is not enough.
    const DATASET_FILE_RE = /\.(csv|json|jsonl)(\.gz)?$/;
    const MAX_DATASET_DEPTH = 4; // sub-directory levels below training-data/
    const MAX_DATASET_ENTRIES = 5000;

    // Walk the data dir (real directories only — symlinked directories are
    // not followed) and return the dataset files, each checked with the path
    // validator so nothing resolving outside the data dir is listed.
    function listDatasetFiles(RED) {
        const dataDir = getDataDir(RED);
        const opts = { allowedBases: getAllowedBases(RED), base: dataDir };
        const found = [];
        function walk(dir, rel, depth) {
            let entries;
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch (err) {
                return;
            }
            entries.sort(function (a, b) {
                return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
            });
            for (const entry of entries) {
                if (found.length >= MAX_DATASET_ENTRIES) return;
                const relName = rel ? rel + "/" + entry.name : entry.name;
                const checked = validatePath(path.join(dir, entry.name), opts);
                if (!checked.ok) continue;
                if (entry.isDirectory()) {
                    if (depth < MAX_DATASET_DEPTH) walk(checked.resolved, relName, depth + 1);
                    continue;
                }
                if (!DATASET_FILE_RE.test(entry.name)) continue;
                let stats;
                try {
                    stats = fs.statSync(checked.resolved);
                } catch (err) {
                    continue;
                }
                if (!stats.isFile()) continue;
                found.push({
                    name: relName,
                    path: path.join(dataDir, relName),
                    size: stats.size,
                    modified: stats.mtime,
                    compressed: entry.name.endsWith(".gz")
                });
            }
        }
        walk(dataDir, "", 0);
        return found;
    }

    // Resolve a download request — a file name or a "/"-separated path
    // relative to the data dir, as /datasets lists it (URL-encoded, so it
    // arrives as one route parameter). Every segment must be a plain name
    // (its own basename: no "..", ".", empty or absolute parts), the depth is
    // bounded like the listing, and the path validator checks the result
    // (symlinks resolved) stays inside the data dir. Returns null if refused.
    function resolveDownloadPath(RED, requested) {
        if (typeof requested !== "string" || requested.length === 0) return null;
        const segments = requested.replace(/\\/g, "/").split("/");
        if (segments.length > MAX_DATASET_DEPTH + 1) return null;
        for (const segment of segments) {
            if (!segment || segment === "." || segment === ".." || segment !== path.basename(segment)) return null;
        }
        const dataDir = getDataDir(RED);
        const checked = validatePath(path.join(dataDir, ...segments), {
            allowedBases: getAllowedBases(RED),
            base: dataDir
        });
        return checked.ok ? checked.resolved : null;
    }

    function isRegularFile(p) {
        try {
            return fs.statSync(p).isFile();
        } catch (err) {
            return false;
        }
    }

    // Get available datasets
    RED.httpAdmin.get(
        "/training-data-collector/datasets",
        needsPermission(RED, "training-data-collector.read"),
        function (req, res) {
            try {
                const dataDir = getDataDir(RED);
                if (!fs.existsSync(dataDir)) {
                    return res.json({ datasets: [], path: dataDir });
                }
                res.json({ datasets: listDatasetFiles(RED), path: dataDir });
            } catch (err) {
                res.status(500).json({ error: err.message });
            }
        }
    );

    // Check S3 availability
    RED.httpAdmin.get(
        "/training-data-collector/s3-status",
        needsPermission(RED, "training-data-collector.read"),
        function (req, res) {
            res.json({
                available: S3Client !== null,
                message: S3Client ? "AWS SDK available" : "Install @aws-sdk/client-s3 for S3 support"
            });
        }
    );

    // Download dataset (:filename may be a URL-encoded relative path such as
    // "line1%2Fmotor_….csv" for exports written to an outputPath).
    RED.httpAdmin.get(
        "/training-data-collector/download/:filename",
        needsPermission(RED, "training-data-collector.read"),
        function (req, res) {
            try {
                // SECURITY: traversal (../../etc/passwd), absolute paths and
                // symlinks out of the data dir are refused here.
                const resolved = resolveDownloadPath(RED, req.params.filename || "");
                if (!resolved) {
                    return res.status(400).json({ error: "Invalid filename" });
                }

                let target = isRegularFile(resolved) ? resolved : null;
                if (!target && !/[\\/]/.test(req.params.filename)) {
                    // A bare file name not at the top level: accept it when
                    // exactly one listed dataset in a sub-directory has it.
                    const name = req.params.filename;
                    const matches = listDatasetFiles(RED).filter(function (d) {
                        return d.name.endsWith("/" + name);
                    });
                    if (matches.length > 1) {
                        return res.status(409).json({
                            error: "Ambiguous filename, request one of: " + matches.map((d) => d.name).join(", ")
                        });
                    }
                    if (matches.length === 1) {
                        const again = resolveDownloadPath(RED, matches[0].name);
                        target = again && isRegularFile(again) ? again : null;
                    }
                }
                if (!target) {
                    return res.status(404).json({ error: "File not found" });
                }

                res.download(target, path.basename(target));
            } catch (err) {
                res.status(500).json({ error: err.message });
            }
        }
    );
};
