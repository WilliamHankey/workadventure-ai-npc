/**
 * listenConfirm: lets a parked NPC ("Wally") confirm that the singing NPC
 * ("Zackary", via the voice-zackary LiveKit participant) is actually live.
 *
 * The actual audio detection runs in Python (bot/voice/listen_confirm.py) using
 * the livekit SDK, because the node-side livekit-client is browser-only and
 * cannot run inside the bot container. That Python listener joins the shared
 * bubble room, subscribes to voice-zackary, measures real RMS energy, and —
 * when sustained singing is detected — writes a heartbeat flag to
 * bot/voice/.singing.now (JSON: { ts, identity, transcript }). Both the Python
 * listener (host) and Wally's container see the same file via the project bind
 * mount (C:\Users\wchan\workadventure <-> /usr/src/app).
 *
 * This module polls that flag file: when it sees a *recent* singing marker it
 * has not yet acknowledged (cooldown-gated), it fires onHeard() once so Wally
 * speaks a confirmation bubble — the in-world counterpart of the assistant's
 * offline listener probe that already proved Zackary sings.
 *
 * Enable with BOT_LISTEN_CONFIRM=1 on the listener bot (Wally).
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const FLAG_FILE = process.env.BOT_LISTEN_FLAG_FILE ?? join(process.cwd(), "voice", ".singing.now");

export interface ListenConfirmOptions {
    /** Identity being listened for, e.g. "zackary". Used only in logs. */
    anchor: string;
    /** Called once when a recent singing marker is observed. Re-armed after cooldown. */
    onHeard: (info: { identity: string }) => void;
    /** Poll interval (ms). */
    intervalMs?: number;
    /** A marker older than this (ms) is ignored (stale). */
    freshMs?: number;
    /** After firing, stay quiet for this long (ms). */
    cooldownMs?: number;
}

export function startListenConfirm(opts: ListenConfirmOptions): () => void {
    const intervalMs = opts.intervalMs ?? 2500;
    const freshMs = opts.freshMs ?? 8000;
    const cooldownMs = opts.cooldownMs ?? 20_000;
    let coolingUntil = 0;
    let stopped = false;

    const tick = (): void => {
        if (stopped) return;
        try {
            if (existsSync(FLAG_FILE)) {
                const raw = readFileSync(FLAG_FILE, "utf8").trim();
                if (raw) {
                    const data = JSON.parse(raw) as { ts?: number; identity?: string };
                    const ts = typeof data.ts === "number" ? data.ts : 0;
                    const age = Date.now() - ts;
                    if (ts > 0 && age <= freshMs) {
                        const now = Date.now();
                        if (now >= coolingUntil) {
                            coolingUntil = now + cooldownMs;
                            console.log(`[listenConfirm] fresh singing marker from ${data.identity ?? opts.anchor} (age ${age}ms) — confirming`);
                            opts.onHeard({ identity: data.identity ?? opts.anchor });
                        }
                    }
                }
            }
        } catch (err) {
            // transient read/parse error — ignore, try next tick
        }
        if (!stopped) {
            setTimeout(tick, intervalMs);
        }
    };
    setTimeout(tick, intervalMs);
    return () => {
        stopped = true;
    };
}
