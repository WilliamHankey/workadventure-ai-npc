import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app";

describe("bridge app", () => {
    it("serves GET /health with status ok", async () => {
        const app = buildApp();
        const res = await app.inject({ method: "GET", url: "/health" });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ status: "ok" });
        await app.close();
    });
});