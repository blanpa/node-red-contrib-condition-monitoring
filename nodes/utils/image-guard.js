/**
 * Image dimension guard
 * =====================
 *
 * Reads the declared size out of a PNG or JPEG header and refuses images
 * whose pixel count exceeds a cap, BEFORE a decoder gets to allocate for
 * them. pngjs sizes its output buffer from the IHDR chunk and zero-fills
 * whatever pixel data is missing, so a 68-byte PNG claiming 20000x20000
 * decodes into a 1.6 GB buffer. jpeg-js has its own 100 MP / 512 MB cap;
 * the JPEG check here only makes the limit uniform and the error message
 * ours.
 *
 * The header check allocates nothing in proportion to the declared size: it
 * reads eight fixed bytes of a PNG and walks the marker table of a JPEG.
 *
 * Interlaced (Adam7) PNGs need one more step. pngjs 7 inflates their image
 * data with an unbounded zlib.inflateSync — only the non-interlaced path
 * passes a maxLength — so a 600 KB file declaring 8x8 can inflate to
 * hundreds of MB. For those the guard inflates the IDAT stream itself, capped
 * at the exact raw size the header implies, and rejects the image when the
 * stream holds more. That costs one extra inflate of a legitimate interlaced
 * image, bounded by its declared (already capped) size.
 *
 * @module utils/image-guard
 */

"use strict";

const zlib = require("zlib");

// 50 megapixels: 200 MB of RGBA, far above any model input and the editor
// preview, far below the point where a decode starts hurting the process.
const DEFAULT_MAX_PIXELS = 50 * 1000 * 1000;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPng(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < PNG_SIGNATURE.length) return false;
    for (let i = 0; i < PNG_SIGNATURE.length; i++) {
        if (buf[i] !== PNG_SIGNATURE[i]) return false;
    }
    return true;
}

function isJpeg(buf) {
    return Buffer.isBuffer(buf) && buf.length > 1 && buf[0] === 0xff && buf[1] === 0xd8;
}

function tooLarge(width, height, maxPixels) {
    const err = new Error(
        "image too large: " +
            width +
            "x" +
            height +
            " (" +
            ((width * height) / 1e6).toFixed(1) +
            " MP) exceeds the " +
            (maxPixels / 1e6).toFixed(0) +
            " MP limit"
    );
    err.code = "EIMAGETOOLARGE";
    // Short form for the node status line (error-handler convention: the
    // full text goes to node.error, the status shows a class).
    err.statusText = "image too large";
    return err;
}

function resolveMaxPixels(opts) {
    const n = opts && Number(opts.maxPixels);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_PIXELS;
}

function checkDimensions(width, height, maxPixels) {
    if (!(width > 0) || !(height > 0)) {
        const err = new Error("invalid image header: " + width + "x" + height);
        err.code = "EIMAGEHEADER";
        err.statusText = "bad image header";
        throw err;
    }
    if (width * height > maxPixels) throw tooLarge(width, height, maxPixels);
    return { width, height };
}

/**
 * Validate the IHDR dimensions of a PNG buffer — and, for an interlaced
 * PNG, that its image data does not inflate beyond what those dimensions
 * hold (see the module comment).
 *
 * @param {Buffer} buf
 * @param {Object} [opts]
 * @param {number} [opts.maxPixels=50e6] - width*height cap
 * @returns {{width:number, height:number}} the declared size
 * @throws {Error} code EIMAGETOOLARGE when the cap is exceeded or interlaced
 *   image data inflates past the declared size, EIMAGEHEADER when the buffer
 *   is not a PNG or the header is truncated / zero-sized
 */
function assertPngDimensions(buf, opts) {
    const maxPixels = resolveMaxPixels(opts);
    // Signature (8) + IHDR length (4) + "IHDR" (4) + width (4) + height (4).
    if (!isPng(buf) || buf.length < 24) {
        const err = new Error("invalid image header: not a PNG or truncated before IHDR");
        err.code = "EIMAGEHEADER";
        err.statusText = "bad image header";
        throw err;
    }
    const size = checkDimensions(buf.readUInt32BE(16), buf.readUInt32BE(20), maxPixels);
    // IHDR data: width (4) height (4) bit depth (1) colour type (1)
    // compression (1) filter (1) interlace (1) — interlace sits at byte 28.
    if (buf.length > 28 && buf[28] === 1) assertInterlacedPngData(buf, size.width, size.height);
    return size;
}

// Channels per pixel for each PNG colour type (grey, RGB, palette, grey+alpha,
// RGBA). Unknown types are left to the decoder, which rejects them.
const PNG_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

// Adam7 passes: [xStart, yStart, xStep, yStep].
const ADAM7 = [
    [0, 0, 8, 8],
    [4, 0, 8, 8],
    [0, 4, 4, 8],
    [2, 0, 4, 4],
    [0, 2, 2, 4],
    [1, 0, 2, 2],
    [0, 1, 1, 2]
];

/**
 * Exact size of the decompressed (still filtered) image data of an
 * Adam7-interlaced PNG: per non-empty pass, one filter byte plus the packed
 * pixel bytes for each row.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} bitDepth
 * @param {number} colorType
 * @returns {number|null} byte count, or null for an unknown colour type
 */
function interlacedRawSize(width, height, bitDepth, colorType) {
    const channels = PNG_CHANNELS[colorType];
    if (!channels || !(bitDepth > 0)) return null;
    const bitsPerPixel = channels * bitDepth;
    let total = 0;
    for (const [x0, y0, dx, dy] of ADAM7) {
        const passWidth = width > x0 ? Math.ceil((width - x0) / dx) : 0;
        const passHeight = height > y0 ? Math.ceil((height - y0) / dy) : 0;
        if (passWidth === 0 || passHeight === 0) continue;
        total += passHeight * (1 + Math.ceil((passWidth * bitsPerPixel) / 8));
    }
    return total;
}

/**
 * Inflate the IDAT data of an interlaced PNG with the output capped at the
 * raw size its header implies, so pngjs's own unbounded inflate of the same
 * stream can never produce more. Throws when the stream inflates to more
 * than that (a decompression bomb); corrupt data is left to the decoder.
 *
 * @param {Buffer} buf - a PNG whose header has already been checked
 * @param {number} width
 * @param {number} height
 */
function assertInterlacedPngData(buf, width, height) {
    const expected = interlacedRawSize(width, height, buf[24], buf[25]);
    if (expected === null) return; // unsupported format: pngjs refuses it itself
    const idat = [];
    let offset = 8;
    while (offset + 8 <= buf.length) {
        const length = buf.readUInt32BE(offset);
        const type = buf.toString("latin1", offset + 4, offset + 8);
        const start = offset + 8;
        if (start + length > buf.length) break; // truncated: pngjs reports it
        if (type === "IDAT") idat.push(buf.subarray(start, start + length));
        if (type === "IEND") break;
        offset = start + length + 4; // skip the CRC
    }
    if (idat.length === 0) return; // no image data: pngjs reports it
    try {
        zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: expected });
    } catch (e) {
        if (e && (e.code === "ERR_BUFFER_TOO_LARGE" || e instanceof RangeError)) {
            const err = new Error(
                "invalid PNG image data: inflates to more than the " +
                    expected +
                    " bytes a " +
                    width +
                    "x" +
                    height +
                    " image holds"
            );
            err.code = "EIMAGETOOLARGE";
            err.statusText = "image data too large";
            throw err;
        }
        // Corrupt or truncated data is the decoder's to report: its own
        // inflate of the same bytes fails at the same point, i.e. before
        // producing more than `expected` bytes. (pngjs reads exactly the
        // IDAT chunks found here, and refuses truncated chunks or data after
        // IEND before inflating anything.)
    }
}

/**
 * Validate the SOFn dimensions of a JPEG buffer by walking the marker
 * segments. A buffer without a readable SOF marker is left to the decoder
 * (it fails there with its own message) — this guard only ever rejects
 * what it can prove too large.
 *
 * @param {Buffer} buf
 * @param {Object} [opts]
 * @param {number} [opts.maxPixels=50e6]
 * @returns {{width:number, height:number}|null} the declared size, or null
 *   when no SOF marker was found
 * @throws {Error} code EIMAGETOOLARGE when the cap is exceeded
 */
function assertJpegDimensions(buf, opts) {
    const maxPixels = resolveMaxPixels(opts);
    if (!isJpeg(buf)) return null;
    let i = 2;
    while (i + 3 < buf.length) {
        if (buf[i] !== 0xff) {
            i++;
            continue;
        }
        const marker = buf[i + 1];
        // Fill bytes and stand-alone markers (RSTn, SOI, EOI, TEM) carry no length.
        if (marker === 0xff) {
            i++;
            continue;
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
            i += 2;
            continue;
        }
        if (marker === 0xda) return null; // start of scan: no SOF seen before the image data
        const length = buf.readUInt16BE(i + 2);
        const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof) {
            if (i + 8 >= buf.length) return null;
            // SOF payload: precision (1), height (2), width (2), …
            const height = buf.readUInt16BE(i + 5);
            const width = buf.readUInt16BE(i + 7);
            return checkDimensions(width, height, maxPixels);
        }
        if (length < 2) return null;
        i += 2 + length;
    }
    return null;
}

/**
 * Format-dispatching guard: PNG and JPEG buffers are checked, anything else
 * is returned as null for the caller's own format handling.
 *
 * @param {Buffer} buf
 * @param {Object} [opts]
 * @param {number} [opts.maxPixels=50e6]
 * @returns {{width:number, height:number}|null}
 */
function assertImageDimensions(buf, opts) {
    if (isPng(buf)) return assertPngDimensions(buf, opts);
    if (isJpeg(buf)) return assertJpegDimensions(buf, opts);
    return null;
}

module.exports = {
    DEFAULT_MAX_PIXELS,
    isPng,
    isJpeg,
    assertPngDimensions,
    assertJpegDimensions,
    assertImageDimensions,
    interlacedRawSize
};
