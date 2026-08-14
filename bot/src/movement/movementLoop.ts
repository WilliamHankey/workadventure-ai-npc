import { PositionMessage_Direction } from "@workadventure/messages";

export interface Point {
    x: number;
    y: number;
}

export interface Step {
    x: number;
    y: number;
    direction: PositionMessage_Direction;
    moving: boolean;
}

/**
 * Maps a movement delta to the wire Direction enum:
 * RIGHT=1, DOWN=2, LEFT=3, UP=0 (dominant axis wins).
 */
export function directionOf(from: Point, to: Point): PositionMessage_Direction {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (Math.abs(dx) > Math.abs(dy)) {
        return dx > 0 ? PositionMessage_Direction.RIGHT : PositionMessage_Direction.LEFT;
    }
    return dy > 0 ? PositionMessage_Direction.DOWN : PositionMessage_Direction.UP;
}

/**
 * One step of straight-line movement: advances `speed * dt` pixels toward the
 * target, clamps on arrival and reports `moving: false`.
 */
export function computeNextStep(options: {
    from: Point;
    to: Point;
    speed: number;
    dt: number;
}): Step {
    const { from, to, speed, dt } = options;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.hypot(dx, dy);
    const direction = directionOf(from, to);

    if (distance <= speed * dt) {
        return { x: to.x, y: to.y, direction, moving: false };
    }

    const t = (speed * dt) / distance;
    return {
        x: Math.round(from.x + dx * t),
        y: Math.round(from.y + dy * t),
        direction,
        moving: true,
    };
}

export interface WalkerOptions {
    start: Point;
    waypoints: Point[];
    speed?: number; // px per second
    tickMs?: number; // interval between steps when started
    onStep: (step: Step) => void;
    onComplete?: () => void;
}

/**
 * Walks a list of waypoints in order. `step(dt)` is the pure/testable engine;
 * `start()`/`stop()` drive it from a timer.
 */
export class WaypointWalker {
    private readonly speed: number;
    private readonly tickMs: number;
    private readonly waypoints: Point[];
    private targetIndex = 0;
    private _position: Point;
    private _completed = false;
    private timer: ReturnType<typeof setInterval> | null = null;

    constructor(private readonly options: WalkerOptions) {
        if (options.waypoints.length === 0) {
            throw new Error("waypoints must not be empty");
        }
        this.speed = options.speed ?? 80;
        this.tickMs = options.tickMs ?? 200;
        this.waypoints = options.waypoints;
        this._position = { ...options.start };
    }

    get position(): Point {
        return { ...this._position };
    }

    get completed(): boolean {
        return this._completed;
    }

    /** Restarts the route from the first waypoint (used for looping). */
    reset(): void {
        this.targetIndex = 0;
        this._completed = false;
    }

    /** Advances the walk by dt seconds; call from tests or from a timer. */
    step(dt: number): void {
        if (this._completed) {
            return;
        }
        const target = this.waypoints[this.targetIndex];
        const next = computeNextStep({ from: this._position, to: target, speed: this.speed, dt });
        this._position = { x: next.x, y: next.y };
        this.options.onStep(next);
        if (!next.moving) {
            this.targetIndex += 1;
            if (this.targetIndex >= this.waypoints.length) {
                this._completed = true;
                this.options.onComplete?.();
            }
        }
    }

    start(): void {
        if (this.timer !== null) {
            return;
        }
        this.timer = setInterval(() => this.step(this.tickMs / 1000), this.tickMs);
    }

    stop(): void {
        if (this.timer !== null) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }
}