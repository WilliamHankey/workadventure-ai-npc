#!/usr/bin/env python3
"""Voice agent for the WorkAdventure NPCs (Zackary / Wally).

Custom pipeline (no livekit plugin framework): local faster-whisper STT,
the bridge brain for replies, and edge-tts for speech. The participant
metadata carries the NPC's current WA userId (from bot/voice/.userid-<name>.txt)
so the front attaches the voice to the character standing in the world.

Flow:
  1. Poll the self-hosted LiveKit server (raw twirp RoomService calls with a
     hand-rolled v1 JWT) for the room WA creates per proximity space.
  2. Join as a voice bearer for the NPC: publish a microphone track, subscribe
     to the user's mic.
  3. Energy-VAD the incoming audio; on end of utterance, transcribe with
     faster-whisper (base.en), ask the bridge brain, speak the reply via
     edge-tts back through the same room.
  4. Rejoin whenever the room disappears (WA closes rooms when users leave).
"""
import asyncio
import base64
import hashlib
import hmac
import json
import os
import time
import uuid
from pathlib import Path

import edge_tts
import httpx
import miniaudio
import numpy as np
from faster_whisper import WhisperModel
from livekit import rtc

LIVEKIT_URL = os.environ.get("LIVEKIT_URL", "ws://127.0.0.1:7880")
LIVEKIT_API_KEY = os.environ.get("LIVEKIT_API_KEY", "devkey")
LIVEKIT_API_SECRET = os.environ.get("LIVEKIT_API_SECRET", "12345678901234567890123456789012")
BRIDGE_URL = os.environ.get("BRIDGE_URL", "http://127.0.0.1:3210")
WA_ROOM_ID = os.environ.get(
    "WA_ROOM_ID",
    "http://play.workadventure.localhost/_/global/maps.workadventure.localhost/starter/map.json",
)
AVATAR = os.environ.get("AVATAR", "zackary")
EDGE_VOICE = os.environ.get("EDGE_VOICE", "en-US-GuyNeural")
USERID_FILE = Path(__file__).with_name(f".userid-{AVATAR}.txt")

# When set, Zackary continuously SINGS this lyric line on a loop (user request:
# "start singing continuously instead"). Empty -> normal greeting-once behaviour.
SING = os.environ.get("SING", "")
# Seconds between repeated sung lines when SING is set.
SING_INTERVAL_S = float(os.environ.get("SING_INTERVAL_S", "6.0"))

# When set, Zackary speaks this line on join (proactive greeting) instead of
# only replying. If empty, the brain is asked for an opening line.
GREETING = os.environ.get("GREETING", "")
# Seconds to wait after greeting before starting to listen, so we don't eat our
# own words as the user's utterance.
GREETING_SETTLE_S = float(os.environ.get("GREETING_SETTLE_S", "3.0"))

SAMPLE_RATE = 48000
FRAME_MS = 100  # chunk size for publishing (100ms = 4800 samples)
RMS_THRESHOLD = 280  # int16 RMS above this counts as speech
MIN_SPEECH_S = 0.5  # minimum speech before an utterance can end
SILENCE_S = 1.2  # trailing silence that ends an utterance
MAX_UTTERANCE_S = 12.0

# ---------------------------------------------------------------------------
# LiveKit token (hand-rolled classic v1 JWT — the 1.10.1 server rejects the
# shape minted by livekit-server-sdk 2.x, which omits iat/jti).
# ---------------------------------------------------------------------------


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def mint_token(room: str, metadata: str) -> str:
    now = int(time.time())
    identity = f"voice-{AVATAR}"
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {
        "iss": LIVEKIT_API_KEY,
        "sub": identity,
        "iat": now,
        "exp": now + 3600,
        "jti": uuid.uuid4().hex,
        "name": identity,
        "metadata": metadata,
        "video": {
            "roomJoin": True,
            "room": room,
            "roomCreate": True,
            "roomList": True,
            "roomAdmin": True,
            "canPublish": True,
            "canSubscribe": True,
            "canPublishData": True,
        },
    }
    h = _b64url(json.dumps(header, separators=(",", ":")).encode())
    p = _b64url(json.dumps(payload, separators=(",", ":")).encode())
    sig = _b64url(hmac.new(LIVEKIT_API_SECRET.encode(), f"{h}.{p}".encode(), hashlib.sha256).digest())
    return f"{h}.{p}.{sig}"


# ---------------------------------------------------------------------------
# Raw twirp RoomService calls (no extra client dependency).
# ---------------------------------------------------------------------------

_TWIRP_BASE = LIVEKIT_URL.replace("ws://", "http://").replace("wss://", "https://").rstrip("/") + "/twirp/livekit.RoomService"


async def _twirp(method: str, body: dict, token: str) -> dict:
    async with httpx.AsyncClient(timeout=10) as client:
        res = await client.post(
            f"{_TWIRP_BASE}/{method}",
            headers={"authorization": f"Bearer {token}", "content-type": "application/json"},
            json=body,
        )
        res.raise_for_status()
        return res.json()


async def list_rooms() -> list[dict]:
    token = mint_token("__list__", "{}")
    data = await _twirp("ListRooms", {"names": []}, token)
    return data.get("rooms", []) or []


async def update_participant_metadata(room: str, identity: str, metadata: str) -> None:
    token = mint_token(room, "{}")
    await _twirp(
        "UpdateParticipant",
        {"room": room, "identity": identity, "metadata": metadata},
        token,
    )


# ---------------------------------------------------------------------------
# Audio plumbing helpers.
# ---------------------------------------------------------------------------


def rms_int16(samples: np.ndarray) -> float:
    if samples.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(samples.astype(np.float64) ** 2)))


class SpeechAccumulator:
    """Collects mic frames and detects end-of-utterance by trailing silence."""

    def __init__(self) -> None:
        self.buffer = np.zeros(0, dtype=np.int16)
        self.speaking = False
        self.speech_since: float | None = None
        self.last_speech_at: float | None = None
        self.utterance_start: float | None = None

    def add(self, samples: np.ndarray) -> None:
        self.buffer = np.append(self.buffer, samples)

    def take_utterance(self) -> np.ndarray | None:
        """Returns the current utterance (and clears it) if it has finished."""
        if self.buffer.size == 0:
            return None
        window = self.buffer[-SAMPLE_RATE // 10 :]
        loud = rms_int16(window) > RMS_THRESHOLD
        now = time.monotonic()

        if loud:
            self.speaking = True
            self.last_speech_at = now
            if self.utterance_start is None:
                self.utterance_start = now
        elif self.speaking:
            self.last_speech_at = now

        if self.utterance_start is None:
            return None

        since_speech = now - (self.last_speech_at or self.utterance_start)
        spoken = now - self.utterance_start
        finished = not loud and spoken >= MIN_SPEECH_S and since_speech >= SILENCE_S
        too_long = spoken >= MAX_UTTERANCE_S
        if not (finished or too_long):
            return None

        utterance = self.buffer
        self.buffer = np.zeros(0, dtype=np.int16)
        self.speaking = False
        self.speech_since = None
        self.last_speech_at = None
        self.utterance_start = None
        return utterance


# ---------------------------------------------------------------------------
# The voice session.
# ---------------------------------------------------------------------------


class VoiceSession:
    def __init__(self, room_name: str, user_id: str) -> None:
        self.room_name = room_name
        self.user_id = user_id
        self.identity = f"voice-{AVATAR}"
        self.room = rtc.Room()
        self.accumulator = SpeechAccumulator()
        self.whisper = WhisperModel("base.en", device="cpu", compute_type="int8")
        self.source: rtc.AudioSource | None = None
        self._stop = asyncio.Event()

    async def run(self) -> None:
        token = mint_token(self.room_name, json.dumps({"userId": self.user_id}))
        await self.room.connect(LIVEKIT_URL, token)
        print(f"[voice:{AVATAR}] connected to room '{self.room_name}' as {self.identity} userId={self.user_id}", flush=True)

        # Belt and braces: the server accepts metadata via the token too, but
        # set it explicitly so the front always matches us to the character.
        try:
            await update_participant_metadata(self.room_name, self.identity, json.dumps({"userId": self.user_id}))
        except Exception as err:  # noqa: BLE001 - best-effort
            print(f"[voice:{AVATAR}] metadata update failed (non-fatal): {err}", flush=True)

        # Publish the speaker track.
        self.source = rtc.AudioSource(SAMPLE_RATE, 1)
        # WA's front only attaches remote audio to a character if the track is
        # named "workadventure-scripting-audio" (see LiveKitParticipant.isScriptingAudioPublication).
        # Name it exactly that so the front subscribes + plays Zackary's voice.
        track = rtc.LocalAudioTrack.create_audio_track("workadventure-scripting-audio", self.source)
        await self.room.local_participant.publish_track(
            track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE)
        )
        print(f"[voice:{AVATAR}] speaker track published", flush=True)

        # Proactive behaviour. Two modes:
        #  - SING set  -> Zackary sings the line on a continuous loop (user request).
        #  - otherwise -> greet once, and re-greet whenever a human (non-agent)
        #                participant joins, so whoever walks in gets a spoken hello
        #                even if they arrived after the initial greeting.
        async def greet_now() -> None:
            if GREETING:
                await self._speak(GREETING)
            else:
                try:
                    opener = await self._ask_brain("")
                    if opener:
                        await self._speak(opener)
                except Exception as err:  # noqa: BLE001
                    print(f"[voice:{AVATAR}] greeting via brain failed (non-fatal): {err}", flush=True)

        if SING:
            print(f"[voice:{AVATAR}] SING mode: looping lyric every {SING_INTERVAL_S}s", flush=True)
            while self.room.connection_state == rtc.ConnectionState.CONN_CONNECTED:
                await self._speak(SING)
                await asyncio.sleep(SING_INTERVAL_S)
            return  # loop ended -> exit session so role_loop can rejoin cleanly

        await greet_now()
        # Re-greet on each new human joining the room.
        @self.room.on("participant_connected")
        def on_participant_connected(participant: rtc.RemoteParticipant):  # noqa: ANN001
            if participant.identity and not participant.identity.startswith("voice-"):
                print(f"[voice:{AVATAR}] human joined ({participant.identity}) — re-greeting", flush=True)
                asyncio.ensure_future(greet_now())

        # Let the greeting finish playing before we start listening, so we
        # don't misclassify our own output as the user's utterance.
        await asyncio.sleep(GREETING_SETTLE_S)
        @self.room.on("track_subscribed")
        def on_track_subscribed(track: rtc.Track, publication: rtc.RemoteTrackPublication, participant: rtc.RemoteParticipant):  # noqa: ANN001
            if track.kind == rtc.TrackKind.KIND_AUDIO:
                print(f"[voice:{AVATAR}] mic subscribed from {participant.identity}", flush=True)
                asyncio.ensure_future(self._drain(rtc.AudioStream(track, sample_rate=SAMPLE_RATE, num_channels=1)))

        # VAD loop + disconnect watcher.
        await asyncio.gather(self._vad_loop(), self._wait_for_close())

    async def _wait_for_close(self) -> None:
        while True:
            await asyncio.sleep(2)
            if self.room.connection_state != rtc.ConnectionState.CONN_CONNECTED:
                print(f"[voice:{AVATAR}] room connection no longer connected ({self.room.connection_state}); leaving session", flush=True)
                return

    async def _drain(self, stream: rtc.AudioStream) -> None:
        try:
            async for frame in stream:
                data = frame.data if isinstance(frame.data, bytes) else bytes(frame.data)
                samples = np.frombuffer(data, dtype=np.int16)
                self.accumulator.add(samples)
        except Exception as err:  # noqa: BLE001
            print(f"[voice:{AVATAR}] audio stream ended: {err}", flush=True)

    async def _vad_loop(self) -> None:
        while True:
            await asyncio.sleep(0.1)
            utterance = self.accumulator.take_utterance()
            if utterance is None:
                continue
            print(f"[voice:{AVATAR}] utterance captured ({utterance.size / SAMPLE_RATE:.1f}s)", flush=True)
            try:
                text = self._transcribe(utterance)
                if not text:
                    continue
                print(f"[voice:{AVATAR}] heard: {text}", flush=True)
                reply = await self._ask_brain(text)
                if not reply:
                    continue
                print(f"[voice:{AVATAR}] reply: {reply[:120]}", flush=True)
                await self._speak(reply)
            except Exception as err:  # noqa: BLE001
                print(f"[voice:{AVATAR}] pipeline error: {err}", flush=True)

    def _transcribe(self, samples: np.ndarray) -> str:
        # 48k int16 -> 16k float32 (integer decimation is fine for speech).
        mono = samples[::3].astype(np.float32) / 32768.0
        segments, _info = self.whisper.transcribe(mono, beam_size=1, vad_filter=True)
        return "".join(segment.text for segment in segments).strip()

    async def _ask_brain(self, text: str) -> str:
        # An empty prompt means "please open the conversation" — give the brain
        # a clear cue so it returns a natural greeting rather than echoing "".
        payload = text or "the user just walked up to you — say a short friendly hello and offer to help"
        async with httpx.AsyncClient(timeout=30) as client:
            res = await client.post(
                f"{BRIDGE_URL.rstrip('/')}/chat",
                json={"roomId": WA_ROOM_ID, "selfName": AVATAR.title(), "fromName": "visitor", "text": payload},
            )
            res.raise_for_status()
            return str(res.json().get("reply", "")).strip()

    async def _speak(self, text: str) -> None:
        if self.source is None:
            return
        mp3 = b"".join(
            [chunk["data"] async for chunk in edge_tts.Communicate(text, EDGE_VOICE).stream() if chunk["type"] == "audio"]
        )
        if not mp3:
            return
        decoded = miniaudio.decode(mp3, output_format=miniaudio.SampleFormat.SIGNED16, nchannels=1, sample_rate=24000)
        pcm = np.frombuffer(decoded.samples, dtype=np.int16)
        pcm48 = np.repeat(pcm, 2)  # 24k -> 48k
        # Chop into 100ms frames; pad the last one to a full frame.
        frame = SAMPLE_RATE * FRAME_MS // 1000
        pad = frame - (pcm48.size % frame)
        if pad != frame:
            pcm48 = np.append(pcm48, np.zeros(pad, dtype=np.int16))
        for i in range(0, pcm48.size, frame):
            chunk = pcm48[i : i + frame]
            await self.source.capture_frame(rtc.AudioFrame(chunk.tobytes(), SAMPLE_RATE, 1, chunk.size))
        print(f"[voice:{AVATAR}] spoke {len(pcm) / 24000:.1f}s", flush=True)


# ---------------------------------------------------------------------------
# Main loop: discover the WA proximity room and run a session in it.
# ---------------------------------------------------------------------------


async def role_loop() -> None:
    whisper_ready = asyncio.Event()
    # Warm the whisper model once at startup so the first utterance isn't slow.
    loop = asyncio.get_running_loop()
    loop.run_in_executor(None, lambda: WhisperModel("base.en", device="cpu", compute_type="int8"))

    while True:
        try:
            user_id = USERID_FILE.read_text().strip() if USERID_FILE.exists() else ""
            if not user_id:
                print(f"[voice:{AVATAR}] no {USERID_FILE.name} yet — waiting for the NPC to join the world", flush=True)
                await asyncio.sleep(3)
                continue
            rooms = await list_rooms()
            if not rooms:
                await asyncio.sleep(2)
                continue
            room = sorted(rooms, key=lambda r: len(r.get("participants") or []), reverse=True)[0]
            name = room.get("name") or ""
            if not name:
                continue
            session = VoiceSession(name, user_id)
            await session.run()
        except asyncio.CancelledError:
            raise
        except Exception as err:  # noqa: BLE001
            print(f"[voice:{AVATAR}] session error: {err}", flush=True)
            await asyncio.sleep(5)


if __name__ == "__main__":
    print(f"[voice:{AVATAR}] starting (voice={EDGE_VOICE}, bridge={BRIDGE_URL}, livekit={LIVEKIT_URL})", flush=True)
    asyncio.run(role_loop())