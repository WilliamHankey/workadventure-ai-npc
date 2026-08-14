import { SayMessageType, SetPlayerDetailsMessage, type ServerToClientMessage } from "@workadventure/messages";
import type { BotConnection } from "./connectBot";
import { TokenBucket } from "../rateLimit";

export interface ChatOptions {
    /** Bridge base URL, e.g. "http://127.0.0.1:3210". */
    bridgeUrl: string;
    /** Full room URL, forwarded to the bridge as context. */
    roomId: string;
    /** This bot's own name. When set, the bot only answers messages that
     *  mention this name, or (when `primary`) messages that mention no bot
     *  name at all. Without it, the bot answers everything (legacy mode). */
    botName?: string;
    /** Names of sibling bots. Messages mentioning one of these names are
     *  left for that bot to answer. */
    peerNames?: string[];
    /** When true (and `botName` is set), unaddressed messages are answered
     *  by this bot. Exactly one bot in a room should be primary. */
    primary?: boolean;
    /** Pause before calling the brain, for natural pacing. */
    thinkDelayMs?: number;
    /** Minimum spacing between replies (token bucket refill interval). */
    minReplyDelayMs?: number;
    /** How long the speech bubble stays up before the bot clears it. */
    bubbleClearMs?: number;
    /** Timeout for a single bridge request. */
    timeoutMs?: number;
    onError?: (err: unknown) => void;
}

const DEFAULT_THINK_DELAY_MS = 2000;
const DEFAULT_MIN_REPLY_DELAY_MS = 2000;
const DEFAULT_BUBBLE_CLEAR_MS = 8000;
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Wires the bot to the bridge brain: listens for room chat (delivered as
 * `PlayerDetailsUpdatedMessage` with a `sayMessage`), asks the bridge for a
 * reply, and speaks it back as a speech bubble.
 *
 * Returns a stop function that clears pending timers.
 */
export function startChat(bot: BotConnection, options: ChatOptions): () => void {
    const thinkDelayMs = options.thinkDelayMs ?? DEFAULT_THINK_DELAY_MS;
    const minReplyDelayMs = options.minReplyDelayMs ?? DEFAULT_MIN_REPLY_DELAY_MS;
    const bubbleClearMs = options.bubbleClearMs ?? DEFAULT_BUBBLE_CLEAR_MS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    // One token per interval: at most one reply per `minReplyDelayMs`.
    const bucket = new TokenBucket(1, minReplyDelayMs);

    let selfUserId: number | null = null;
    const names = new Map<number, string>();
    const timers = new Set<ReturnType<typeof setTimeout>>();

    const me = options.botName?.toLowerCase();
    const peers = (options.peerNames ?? []).map((peer) => peer.toLowerCase()).filter(Boolean);
    // UserIds of sibling NPCs — chatter from our own kind is never answered,
    // otherwise the bots end up replying to each other's replies in a loop.
    const peerIds = new Set<number>();

    /**
     * Decides whether a chat message is meant for this bot:
     * - mentioning our own name always counts;
     * - mentioning a sibling bot's name means it is NOT for us;
     * - otherwise, only the primary bot answers.
     * Legacy mode (no botName): answer everything, as before.
     */
    function isForMe(text: string): boolean {
        if (!me) {
            return true;
        }
        const normalized = text.toLowerCase();
        if (normalized.includes(me)) {
            return true;
        }
        if (peers.some((peer) => normalized.includes(peer))) {
            return false;
        }
        return options.primary === true;
    }

    const later = (fn: () => void, ms: number): void => {
        const timer = setTimeout(fn, ms);
        timers.add(timer);
    };
    const stop = (): void => {
        for (const timer of timers) {
            clearTimeout(timer);
        }
        timers.clear();
        bot.off("message", handleMessage);
    };

    function handleMessage(message: ServerToClientMessage): void {
        const inner = message.message;
        if (!inner) {
            return;
        }
        if (inner.$case === "roomJoinedMessage") {
            selfUserId = inner.roomJoinedMessage.currentUserId ?? null;
            return;
        }
        if (inner.$case !== "batchMessage") {
            return;
        }
        for (const item of inner.batchMessage.payload) {
            const sub = item.message;
            if (!sub) {
                continue;
            }
            if (sub.$case === "userJoinedMessage") {
                const joined = sub.userJoinedMessage;
                names.set(joined.userId, joined.name);
                if (peers.includes(joined.name.toLowerCase())) {
                    peerIds.add(joined.userId);
                }
                continue;
            }
            if (sub.$case === "userLeftMessage") {
                const leftId = sub.userLeftMessage.userId;
                names.delete(leftId);
                peerIds.delete(leftId);
                continue;
            }
            // Proximity bubble chat (incl. direct messages) is delivered as a
            // public `spaceMessage` in the `proximity` space — NOT a speech bubble.
            // Feed its text through the same name-targeting logic so a DM to this
            // bot ("Wally: ...") triggers a reply, and an unaddressed broadcast is
            // answered only by the primary bot.
            if (sub.$case === "itemEventMessage" || sub.$case === "spaceMessage") {
                const text =
                    sub.$case === "spaceMessage"
                        ? sub.spaceMessage.message
                        : "";
                if (!text || !text.trim()) {
                    continue;
                }
                // spaceMessage carries no sender id; treat as from the nearest human.
                if (peerIds.size === 0 && !isForMe(text)) {
                    // Unaddressed and not primary: skip (no speaker id to attribute).
                    if (options.primary !== true) {
                        continue;
                    }
                }
                if (!bucket.tryTake()) {
                    continue;
                }
                const fromName = "Player";
                later(() => {
                    void (async () => {
                        try {
                            const reply = await askBrain(options, timeoutMs, fromName, text, names);
                            if (!reply) {
                                return;
                            }
                            sendSay(bot, reply);
                            later(() => sendSay(bot, ""), bubbleClearMs);
                        } catch (err) {
                            options.onError?.(err);
                        }
                    })();
                }, thinkDelayMs);
                continue;
            }
            if (sub.$case !== "playerDetailsUpdatedMessage") {
                continue;
            }
            const update = sub.playerDetailsUpdatedMessage;
            const say = update.details?.sayMessage;
            if (!say?.message) {
                continue; // empty bubble (a clear)
            }
            if (say.type !== SayMessageType.SpeechBubble) {
                continue; // don't answer thinking clouds
            }
            if (selfUserId !== null && update.userId === selfUserId) {
                continue; // never reply to ourselves
            }
            if (peerIds.has(update.userId)) {
                continue; // sibling NPC chatter — never answer our own kind
            }
            const text = say.message;
            if (!isForMe(text)) {
                continue; // addressed to a sibling bot (or unaddressed and this bot is not primary)
            }
            if (!bucket.tryTake()) {
                continue; // rate limited: drop, don't queue
            }
            const fromName = names.get(update.userId) ?? `Player ${update.userId}`;
            later(() => {
                void (async () => {
                    try {
                        const reply = await askBrain(options, timeoutMs, fromName, text, names);
                        if (!reply) {
                            return;
                        }
                        sendSay(bot, reply);
                        later(() => sendSay(bot, ""), bubbleClearMs);
                    } catch (err) {
                        options.onError?.(err);
                    }
                })();
            }, thinkDelayMs);
        }
    }

    bot.on("message", handleMessage);
    return stop;
}

async function askBrain(
    options: ChatOptions,
    timeoutMs: number,
    fromName: string,
    text: string,
    names: Map<number, string>,
): Promise<string> {
    const res = await fetch(`${options.bridgeUrl.replace(/\/+$/, "")}/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            roomId: options.roomId,
            selfName: options.botName,
            fromName,
            text,
            players: Array.from(names.values()),
        }),
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
        throw new Error(`bridge returned ${res.status}`);
    }
    const data = (await res.json()) as { reply?: string };
    return data.reply ?? "";
}

function sendSay(bot: BotConnection, message: string): void {
    bot.send({
        message: {
            $case: "setPlayerDetailsMessage",
            setPlayerDetailsMessage: SetPlayerDetailsMessage.fromPartial({
                sayMessage: { message, type: SayMessageType.SpeechBubble },
            }),
        },
    });
}
