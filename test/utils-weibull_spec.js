/** Lifetime statistics behind the trend-predictor's Weibull model. */
const weibull = require("../nodes/utils/weibull");

describe("utils/weibull", () => {
    it("solves R(age + x) / R(age) = 1 - q", () => {
        for (const beta of [0.7, 1, 1.3, 2, 3.5]) {
            for (const age of [0, 1, 400, 1000, 3000]) {
                for (const q of [0.025, 0.5, 0.975]) {
                    const x = weibull.conditionalQuantile(age, beta, 1000, q);
                    const survival = weibull.reliability(age + x, beta, 1000) / weibull.reliability(age, beta, 1000);
                    expect(x).toBeGreaterThan(0);
                    expect(survival).toBeCloseTo(1 - q, 9);
                }
            }
        }
    });

    it("gives a new item its B50 life and a memoryless item the same life at any age", () => {
        expect(weibull.remainingLife(0, 2, 1000, 0.9).median).toBeCloseTo(weibull.bLife(2, 1000, 50), 9);
        for (const age of [0, 500, 50000]) {
            expect(weibull.remainingLife(age, 1, 1000, 0.9).median).toBeCloseTo(1000 * Math.LN2, 6);
        }
    });

    it("shortens the remaining life with age under wear-out and lengthens it under infant mortality", () => {
        const at = (age, beta) => weibull.remainingLife(age, beta, 1000, 0.9).median;
        expect(at(800, 2)).toBeLessThan(at(200, 2));
        expect(at(800, 0.7)).toBeGreaterThan(at(200, 0.7));
    });

    it("widens the interval with the confidence level around the median", () => {
        const narrow = weibull.remainingLife(500, 1.5, 1000, 0.5);
        const wide = weibull.remainingLife(500, 1.5, 1000, 0.95);
        expect(wide.lower).toBeLessThan(narrow.lower);
        expect(narrow.lower).toBeLessThan(narrow.median);
        expect(narrow.median).toBeLessThan(narrow.upper);
        expect(narrow.upper).toBeLessThan(wide.upper);
    });

    it("stays finite and non-negative far beyond the characteristic life", () => {
        // (age/η)^β overflows here; η·(…)^(1/β) − age would be Infinity or NaN
        for (const [age, beta] of [
            [1e6, 100],
            [1e9, 100],
            [1e4, 10]
        ]) {
            const life = weibull.remainingLife(age, beta, 1, 0.95);
            [life.lower, life.median, life.upper].forEach((v) => {
                expect(Number.isFinite(v)).toBe(true);
                expect(v).toBeGreaterThanOrEqual(0);
            });
        }
    });

    it("knows the mean life", () => {
        expect(weibull.mttf(1, 1000)).toBeCloseTo(1000, 6);
        expect(weibull.mttf(2, 1000)).toBeCloseTo((1000 * Math.sqrt(Math.PI)) / 2, 6);
    });
});
