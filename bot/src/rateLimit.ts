/**
 * A simple token bucket used to cap the bot's reply rate (WorkAdventure's
 * chat mute guard silences players that spam — the bot must stay under it).
 *
 * Tokens refill at `refillRate` per `refillIntervalMs`, capped at `capacity`.
 */
export class TokenBucket {
    private tokens: number;
    private lastRefill: number;

    constructor(
        private readonly capacity: number,
        private readonly refillIntervalMs: number,
        private readonly now: () => number = Date.now,
        private readonly refillRate = 1,
    ) {
        this.tokens = capacity;
        this.lastRefill = this.now();
    }

    /** Consumes one token if available; returns false when the bucket is empty. */
    tryTake(): boolean {
        this.refill();
        if (this.tokens >= 1) {
            this.tokens -= 1;
            return true;
        }
        return false;
    }

    private refill(): void {
        const now = this.now();
        const elapsed = now - this.lastRefill;
        if (elapsed >= this.refillIntervalMs) {
            const added = Math.floor(elapsed / this.refillIntervalMs) * this.refillRate;
            this.tokens = Math.min(this.capacity, this.tokens + added);
            this.lastRefill = now;
        }
    }
}
