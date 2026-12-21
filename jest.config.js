module.exports = {
    testEnvironment: "node",
    testMatch: ["**/test/**/*_spec.js"],
    testTimeout: 15000,
    verbose: true,
    testPathIgnorePatterns: [
        "/node_modules/",
        "/\\.venv/",
        "/notebooks_venv/",
        "/training/notebooks/.*/.pixi/",
        "/__pycache__/"
    ],
    // Coverage gate: keeps regressions out of merges/publishes. Measured the way
    // CI measures it — `--omit=optional`, no tfjs/onnx — at ≈79.5/70.0/83.4/80.8
    // as of v0.4.0 (Node 20 container, `npm ci --omit=optional`).
    //
    // The margin below that is deliberately wide. Repeat runs are usually stable
    // to within ~0.1, but one run came in ~4.5 points lower across the board
    // (functions 70.4 -> 65.9, at the v0.3.3 level) and did not reproduce; the cause was not pinned
    // down. Until it is, the gate sits below that outlier rather than just below
    // the typical reading, so a rare low sample cannot redden a green branch.
    //
    // Ratchet up as coverage grows, never down.
    collectCoverageFrom: ["nodes/**/*.js", "!nodes/python/**"],
    coverageThreshold: {
        global: {
            statements: 74,
            branches: 65,
            functions: 78,
            lines: 75
        }
    },
    modulePathIgnorePatterns: ["/\\.venv/", "/notebooks_venv/", "/training/notebooks/.*/.pixi/"],
    // Two test pools:
    //   - "integration": real Node-RED instances. They listen on sockets and
    //     hold their own per-suite resources.
    //   - "unit": everything else, parallelised normally.
    //
    // Jest has no per-project worker limit (`maxWorkers` inside a project entry
    // is ignored with a validation warning), so the serial integration run is
    // done by the npm scripts: `npm test` runs the unit project, then the
    // integration project with --runInBand. A bare `npx jest` runs both pools
    // in one parallel run; the harness copes with that (random port plus an
    // EADDRINUSE retry in red-runtime.js), it is just slower on a small runner.
    projects: [
        {
            displayName: "unit",
            testEnvironment: "node",
            testMatch: ["<rootDir>/test/**/*_spec.js"],
            testPathIgnorePatterns: ["/node_modules/", "<rootDir>/test/integration/"]
        },
        {
            displayName: "integration",
            testEnvironment: "node",
            testMatch: ["<rootDir>/test/integration/**/*_spec.js"]
        }
    ]
};
