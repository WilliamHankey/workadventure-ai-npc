import { describe, expect, it } from "vitest";
import { TokenBucket } from "../src/rateLimit";

describe("TokenBucket", () => {
    it("allows `capacity` tokens immediately, then blocks", () => {
        let now = 0;
        const bucket = new TokenBucket(3, 1000, () => now);
        expect([bucket.tryTake(), bucket.tryTake(), bucket.tryTake()]).toEqual([true, true, true]);
        expect(bucket.tryTake()).toBe(false);
    });

    it("refills one token per interval", () => {
        let now = 0;
        const bucket = new TokenBucket(1, 2000, () => now);
        expect(bucket.tryTake()).toBe(true);
        expect(bucket.tryTake()).toBe(false);
        now = 1999;
        expect(bucket.tryTake()).toBe(false);
        now = 2000;
        expect(bucket.tryTake()).toBe(true);
        expect(bucket.tryTake()).toBe(false);
    });

    it("caps accumulated tokens at capacity after a long idle", () => {
        let now = 0;
        const bucket = new TokenBucket(1, 1000, () => now);
        expect(bucket.tryTake()).toBe(true);
        now = 100_000;
        expect(bucket.tryTake()).toBe(true); // still only one token
        expect(bucket.tryTake()).toBe(false);
    });
});
