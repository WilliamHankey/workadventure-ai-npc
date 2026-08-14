import {
    FilterType,
} from "@workadventure/messages";
import type { BotConnection } from "./connectBot";

/**
 * Joins the bot to a WorkAdventure "Space" over the bot's EXISTING WebSocket
 * connection (the same pusher socket it uses for the room) and registers the
 * bot as a Space *user*.
 *
 * WHY THIS MUST GO OVER THE WEBSOCKET (not a separate gRPC client)
 * ----------------------------------------------------------------
 * The browser front joins a space by sending `joinSpaceQuery` over its pusher
 * WebSocket. The pusher's SpaceToBackForwarder then sends `addSpaceUserQuery`
 * to the back — THAT is what actually creates the space user. The back keys
 * Space.users per-pusher-connection; the front's room user and space user live
 * on the SAME pusher socket, so the roster/audio line up.
 *
 * THE WORLD ROSTER SPACE
 * ----------------------
 * The roster the user sees in the UI is the **world** space named
 * `allWorldUser` (play/src/front/Phaser/Game/GameScene.ts:
 * `const WORLD_SPACE_NAME = "allWorldUser"`; joined at GameScene ~L2393 with
 * FilterType.ALL_USERS and propertiesToSync ["availabilityStatus","chatID"]).
 * This is the space that lists EVERY connected user (William, Alexandre, ...).
 *
 * The plain `"proximity"` space is the *bubble* proximity-chat space — a
 * DIFFERENT space instance. Joining only `"proximity"` makes the bot invisible
 * in the world roster (the front only ever adds it to `allWorldUser` for the
 * global list). So the bot MUST join `allWorldUser` to appear in the roster.
 *
 * Flow (mirrors GameScene.ts + RoomConnection.ts):
 *   1. joinSpaceQuery -> pusher -> back (creates/gets Space, returns spaceUserId)
 *   2. the pusher's registerUser() builds the SpaceUser from socketData (the
 *      bot's name/uuid from the OIDC auth token) and forwards addSpaceUserQuery
 *      to the back — that is what makes the bot a real roster member.
 *   3. addSpaceFilterMessage (watch) so the back delivers initSpaceUsersMessage
 *      (the roster) and the bot receives space events.
 */

export interface SpaceJoinOptions {
    /** World roster space name. Defaults to the front's world space ("allWorldUser"). */
    spaceName?: string;
    /** Properties to keep synced (the front uses availabilityStatus + chatID for the world space). */
    propertiesToSync?: string[];
    /** When true, also join the "proximity" bubble space so the bot receives bubble
     *  chat, DMs and the LiveKit invitation (audio window + a seat for the voice agent). */
    joinProximity?: boolean;
    /** Optional callback for private space events (DMs, livekitInvitationMessage). */
    onPrivateEvent?: (spaceName: string, event: unknown) => void;
}

const WORLD_SPACE_NAME = "allWorldUser";
const PROXIMITY_SPACE_NAME = "proximity";

export class SpaceConnection {
    private readonly bot: BotConnection;
    private readonly spaceName: string;
    private readonly propertiesToSync: string[];
    private readonly joinProximity: boolean;
    private readonly onPrivateEvent?: (spaceName: string, event: unknown) => void;
    private joined = false;
    private spaceUserId: string | undefined;

    constructor(bot: BotConnection, options: SpaceJoinOptions = {}) {
        this.bot = bot;
        this.spaceName = options.spaceName ?? WORLD_SPACE_NAME;
        this.propertiesToSync = options.propertiesToSync ?? ["availabilityStatus", "chatID"];
        this.joinProximity = options.joinProximity ?? true;
        this.onPrivateEvent = options.onPrivateEvent;
    }

    /** Join the world roster space (and the proximity bubble space) over the bot's WebSocket. */
    async join(): Promise<void> {
        if (this.joined) {
            return;
        }
        this.joined = true;

        this.bot.onPrivateEvent = (spaceName, event) => {
            this.onPrivateEvent?.(spaceName, event);
        };

        // Step 1: join the world roster space so the bot appears in the global roster.
        const spaceUserId = await this.bot.joinSpace(this.spaceName, FilterType.ALL_USERS, this.propertiesToSync);
        this.spaceUserId = spaceUserId;

        // Wait for the pusher's async registerUser() (triggered by joinSpaceQuery) to
        // populate the local space user BEFORE we watch — otherwise Space.handleWatch()
        // throws "spaceUser not found" and the filter (and roster) never arrives.
        await new Promise((r) => setTimeout(r, 1200));
        this.bot.addSpaceFilter(this.spaceName);

        // Step 2: join the proximity (bubble) space. This is where bubble chat, DMs and
        // the LiveKit audio invitation live. Without it the bot can't be a participant in
        // the bubble's LiveKit room (so no audio window, and the voice agent has no seat
        // to publish Zackary's singing into).
        if (this.joinProximity) {
            const proxUserId = await this.bot.joinSpace(PROXIMITY_SPACE_NAME, FilterType.ALL_USERS, this.propertiesToSync);
            // Mark ourselves as present + "mic on" so the back's LivekitCommunicationStrategy
            // counts the bot as a member of the bubble's audio room.
            this.bot.updateSpaceUserFields(PROXIMITY_SPACE_NAME, proxUserId, {
                availabilityStatus: 1,
                microphone: true,
            });
            await new Promise((r) => setTimeout(r, 1200));
            this.bot.addSpaceFilter(PROXIMITY_SPACE_NAME);
            console.log(`[space] joined space "${PROXIMITY_SPACE_NAME}" (bubble) + watching (member id "${proxUserId}")`);

            // Persist the FULL spaceUserId so the host voice agent (bot/voice/agent.py)
            // can publish Zackary's singing under the exact id the front maps back to this
            // character (front does getSpaceUserBySpaceUserId(metadata.userId)). A bare id
            // like "72" won't match -> no audio window for the bot.
            // The agent reads from bot/voice/.userid-<name>.txt (a host bind mount), so
            // write there (relative to cwd /usr/src/app/bot).
            try {
                const fs = await import("fs");
                const path = await import("path");
                const file = path.join(process.cwd(), "voice", ".userid-" + (process.env.BOT_NAME ?? "bot").toLowerCase() + ".txt");
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, proxUserId, "utf8");
                console.log(`[space] wrote full spaceUserId -> ${file}`);
            } catch (err) {
                console.error("[space] userid persist failed:", (err as Error).message);
            }
        }

        console.log(`[space] joined space "${this.spaceName}" + watching (member id "${spaceUserId}")`);
    }

    /** Leave the spaces. */
    leave(): void {
        if (!this.joined || !this.spaceUserId) {
            return;
        }
        try {
            this.bot.updateSpaceUser(this.spaceName, { spaceUserId: this.spaceUserId, availabilityStatus: 0 });
            this.bot.leaveSpace(this.spaceName);
            if (this.joinProximity) {
                this.bot.leaveSpace(PROXIMITY_SPACE_NAME);
            }
        } catch (err) {
            console.error("[space] leave failed:", (err as Error).message);
        }
        this.joined = false;
        this.spaceUserId = undefined;
    }
}

// Re-export the message type so callers can construct payloads without deep imports.
export type { SpaceUser };
