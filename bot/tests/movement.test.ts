import { describe, expect, it } from "vitest";
import { computeNextStep, directionOf, WaypointWalker } from "../src/movement/movementLoop";

describe("directionOf", () => {
    it("maps dx/dy to the Direction enum (RIGHT=1, DOWN=2, LEFT=3, UP=0)", () => {
        expect(directionOf({ x: 0, y: 0 }, { x: 10, y: 0 })).toBe(1); // right
        expect(directionOf({ x: 0, y: 0 }, { x: 0, y: 10 })).toBe(2); // down
        expect(directionOf({ x: 0, y: 0 }, { x: -10, y: 0 })).toBe(3); // left
        expect(directionOf({ x: 0, y: 0 }, { x: 0, y: -10 })).toBe(0); // up
        expect(directionOf({ x: 0, y: 0 }, { x: 8, y: 6 })).toBe(1); // dominant axis wins
    });
});

describe("computeNextStep", () => {
    it("moves toward the target by speed*dt and keeps moving", () => {
        const step = computeNextStep({ from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, speed: 100, dt: 0.5 });
        expect(step).toEqual({ x: 50, y: 0, direction: 1, moving: true });
    });

    it("clamps to the target on arrival and stops moving", () => {
        const step = computeNextStep({ from: { x: 0, y: 0 }, to: { x: 20, y: 20 }, speed: 100, dt: 1 });
        expect(step).toEqual({ x: 20, y: 20, direction: 2, moving: false });
    });

    it("arrives exactly when the distance equals speed*dt", () => {
        const step = computeNextStep({ from: { x: 0, y: 0 }, to: { x: 50, y: 0 }, speed: 100, dt: 0.5 });
        expect(step.moving).toBe(false);
        expect(step.x).toBe(50);
    });
});

describe("WaypointWalker", () => {
    it("walks waypoints in order, signalling each step and completing", () => {
        const steps: Array<{ x: number; y: number; moving: boolean }> = [];
        const walker = new WaypointWalker({
            start: { x: 0, y: 0 },
            waypoints: [{ x: 100, y: 0 }, { x: 100, y: 100 }],
            speed: 100,
            onStep: (s) => steps.push(s),
        });

        // 1s ticks: reach (100,0) after the first tick, then head down
        walker.step(1);
        walker.step(1);
        walker.step(1);

        const firstStop = steps.findIndex((s) => !s.moving);
        expect(firstStop).toBe(0); // arrival at the first waypoint on tick 1
        expect(steps[0]).toEqual({ x: 100, y: 0, direction: 1, moving: false });

        // After 3 ticks we should have stopped at (100,100) and completed
        expect(walker.completed).toBe(true);
        expect(walker.position).toEqual({ x: 100, y: 100 });
        const last = steps[steps.length - 1];
        expect(last.x).toBe(100);
        expect(last.y).toBe(100);
        expect(last.moving).toBe(false);
    });

    it("does not emit steps after completion", () => {
        const steps: unknown[] = [];
        const walker = new WaypointWalker({
            start: { x: 0, y: 0 },
            waypoints: [{ x: 10, y: 0 }],
            speed: 100,
            onStep: (s) => steps.push(s),
        });
        walker.step(1);
        walker.step(1);
        walker.step(1);
        expect(steps).toHaveLength(1);
    });

    it("can reset after completion to loop again", () => {
        const steps: unknown[] = [];
        const walker = new WaypointWalker({
            start: { x: 0, y: 0 },
            waypoints: [{ x: 10, y: 0 }],
            speed: 100,
            onStep: (s) => steps.push(s),
        });
        walker.step(1); // arrives and completes
        expect(walker.completed).toBe(true);
        walker.reset();
        expect(walker.completed).toBe(false);
        walker.step(1); // second lap
        expect(steps).toHaveLength(2);
        expect(walker.completed).toBe(true);
    });

    it("rejects empty waypoints", () => {
        expect(
            () =>
                new WaypointWalker({
                    start: { x: 0, y: 0 },
                    waypoints: [],
                    onStep: () => undefined,
                }),
        ).toThrow();
    });
});