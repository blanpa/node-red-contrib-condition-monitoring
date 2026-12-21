/**
 * Weibull lifetime statistics for the trend-predictor node.
 *
 * Pure functions of their arguments. Ages, η and the results share one time
 * unit, whichever the caller uses.
 */
"use strict";

/** R(t) = exp(−(t/η)^β): share of the population that survives to age t. */
function reliability(t, beta, eta) {
    return Math.exp(-Math.pow(t / eta, beta));
}

/** h(t) = (β/η)·(t/η)^(β−1): failure rate at age t. */
function hazard(t, beta, eta) {
    return (beta / eta) * Math.pow(t / eta, beta - 1);
}

/** Mean life of a new item: η·Γ(1 + 1/β). */
function mttf(beta, eta) {
    return eta * gammaApprox(1 + 1 / beta);
}

/** Age at which `percentFailed` % of the population has failed. */
function bLife(beta, eta, percentFailed) {
    return eta * Math.pow(-Math.log(1 - percentFailed / 100), 1 / beta);
}

/**
 * Remaining life that a share `q` of the items which reached `age` will not
 * exceed: the x that solves R(age + x) / R(age) = 1 − q, i.e.
 *   x = η·[(age/η)^β − ln(1 − q)]^(1/β) − age.
 *
 * This is conditional on having survived so far. The distance to a fixed
 * B-life is not: it turns negative for every item that outlives it.
 */
function conditionalQuantile(age, beta, eta, q) {
    const spent = Math.pow(age / eta, beta);
    const hazardToGo = -Math.log(1 - q);
    if (spent < hazardToGo) return eta * Math.pow(spent + hazardToGo, 1 / beta) - age;
    // Same value without subtracting two nearly equal ages (nor two infinite
    // ones, once (age/η)^β overflows).
    return age * Math.expm1(Math.log1p(hazardToGo / spent) / beta);
}

/**
 * Remaining life of an item that has reached `age`: the median and the central
 * interval that holds `level` of the remaining lives. The interval is the
 * spread between items for *known* β and η; it does not include the
 * uncertainty of a β and η estimated from a few failures.
 *
 * @returns {{median:number, lower:number, upper:number}}
 */
function remainingLife(age, beta, eta, level) {
    return {
        median: conditionalQuantile(age, beta, eta, 0.5),
        lower: conditionalQuantile(age, beta, eta, (1 - level) / 2),
        upper: conditionalQuantile(age, beta, eta, (1 + level) / 2)
    };
}

/** What the shape parameter says about the failure mode. */
function interpretBeta(beta) {
    if (beta < 1) {
        return {
            phase: "infant_mortality",
            trend: "decreasing failure rate",
            recommendation: "Check manufacturing/installation quality"
        };
    } else if (beta === 1) {
        return {
            phase: "useful_life",
            trend: "constant failure rate",
            recommendation: "Normal maintenance schedule"
        };
    } else if (beta < 4) {
        return {
            phase: "wear_out",
            trend: "increasing failure rate",
            recommendation: "Preventive replacement recommended"
        };
    }
    return {
        phase: "rapid_wear_out",
        trend: "strongly increasing failure rate",
        recommendation: "Time-based replacement critical"
    };
}

/** Lanczos approximation of the Gamma function. */
function gammaApprox(z) {
    if (!Number.isFinite(z) || z <= 0) return 1; // Safe fallback for invalid inputs
    if (z < 0.5) {
        const sinPiZ = Math.sin(Math.PI * z);
        if (sinPiZ === 0) return 1; // Avoid division by zero at integer values
        return Math.PI / (sinPiZ * gammaApprox(1 - z));
    }
    z -= 1;
    const g = 7;
    const c = [
        0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
        12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
    ];
    let x = c[0];
    for (let i = 1; i < g + 2; i++) {
        x += c[i] / (z + i);
    }
    const t = z + g + 0.5;
    const result = Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
    return Number.isFinite(result) ? result : 1;
}

module.exports = { reliability, hazard, mttf, bLife, conditionalQuantile, remainingLife, interpretBeta };
