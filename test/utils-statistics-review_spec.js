/**
 * utils/statistics: RunningStats.remove() reports when the reverse update
 * lost its precision (catastrophic cancellation after a huge value leaves).
 */

"use strict";

const { RunningStats } = require("../nodes/utils/statistics");

describe("RunningStats.remove precision flag", () => {
    it("returns true for ordinary removals and keeps exact moments", () => {
        const r = new RunningStats();
        [1, 2, 3, 4, 5].forEach((v) => r.push(v));
        expect(r.remove(1)).toBe(true);
        expect(r.mean()).toBeCloseTo(3.5, 12);
        expect(r.variance()).toBeCloseTo(1.25, 12);
    });

    it("returns false when removing a value that dominated the accumulator", () => {
        const r = new RunningStats();
        for (let i = 0; i < 99; i++) r.push(50 + (i % 3) - 1);
        r.push(4294967295);
        expect(r.remove(4294967295)).toBe(false);
    });

    it("returns false when the mean overflows", () => {
        const r = new RunningStats();
        r.push(1);
        r.push(1.7e308);
        r.push(1.7e308);
        expect(r.remove(1)).toBe(false);
    });

    it("treats non-finite input and the last value as harmless", () => {
        const r = new RunningStats();
        expect(r.remove(NaN)).toBe(true);
        r.push(3);
        expect(r.remove(3)).toBe(true);
        expect(r.count()).toBe(0);
    });
});
