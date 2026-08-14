import { buildApp } from "./app";

const port = Number(process.env.BRIDGE_PORT ?? 3210);

const app = buildApp();

app
    .listen({ host: "0.0.0.0", port })
    .then(() => {
        console.log(`[bridge] listening on http://0.0.0.0:${port}`);
    })
    .catch((err) => {
        console.error("[bridge] failed to start:", err);
        process.exit(1);
    });