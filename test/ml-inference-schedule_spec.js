"use strict";

/**
 * The auto-update scheduler of ml-inference: any interval up to the
 * configurable maximum (one year), also beyond the 2^31-1 ms a single
 * setTimeout/setInterval can hold.
 */

const { scheduleRepeating, MAX_TIMER_DELAY_MS } = require("../nodes/ml-inference.js");

const DAY_MS = 24 * 60 * 60 * 1000;

describe("ml-inference scheduleRepeating", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("fires a 30-day interval after 30 days, not every millisecond", () => {
        const fn = jest.fn();
        const job = scheduleRepeating(fn, 30 * DAY_MS);

        jest.advanceTimersByTime(1000);
        expect(fn).not.toHaveBeenCalled();

        // Past one maximal timer (~24.8 days), still before the deadline.
        jest.advanceTimersByTime(MAX_TIMER_DELAY_MS);
        expect(fn).not.toHaveBeenCalled();

        jest.advanceTimersByTime(30 * DAY_MS - MAX_TIMER_DELAY_MS - 1000);
        expect(fn).toHaveBeenCalledTimes(1);

        jest.advanceTimersByTime(30 * DAY_MS);
        expect(fn).toHaveBeenCalledTimes(2);
        job.cancel();
    });

    it("handles the one-year maximum and short intervals alike", () => {
        const everySecond = jest.fn();
        const b = scheduleRepeating(everySecond, 1000);
        jest.advanceTimersByTime(5000);
        expect(everySecond).toHaveBeenCalledTimes(5);
        b.cancel();

        const yearly = jest.fn();
        const a = scheduleRepeating(yearly, 31536000 * 1000);
        jest.advanceTimersByTime(364 * DAY_MS);
        expect(yearly).not.toHaveBeenCalled();
        jest.advanceTimersByTime(DAY_MS);
        expect(yearly).toHaveBeenCalledTimes(1);
        a.cancel();
    });

    it("never arms a timer longer than setTimeout accepts", () => {
        const spy = jest.spyOn(global, "setTimeout");
        const job = scheduleRepeating(() => {}, 31536000 * 1000);
        jest.advanceTimersByTime(100 * DAY_MS);
        for (const call of spy.mock.calls) expect(call[1]).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
        job.cancel();
        spy.mockRestore();
    });

    it("stops after cancel()", () => {
        const fn = jest.fn();
        const job = scheduleRepeating(fn, 1000);
        jest.advanceTimersByTime(2500);
        job.cancel();
        jest.advanceTimersByTime(10000);
        expect(fn).toHaveBeenCalledTimes(2);
        expect(jest.getTimerCount()).toBe(0);
    });

    it("keeps the schedule when a check throws", () => {
        const fn = jest.fn(() => {
            throw new Error("boom");
        });
        const job = scheduleRepeating(fn, 1000);
        expect(() => jest.advanceTimersByTime(1000)).toThrow("boom");
        expect(() => jest.advanceTimersByTime(1000)).toThrow("boom");
        expect(fn).toHaveBeenCalledTimes(2);
        job.cancel();
    });
});
