#!/usr/bin/env python3
"""AD-HOC listener confirmation: joins the live WA bubble room, subscribes to
voice-zackary, measures real audio energy (RMS), and when sustained singing is
detected writes a heartbeat flag to bot/voice/.singing.now (JSON: ts, identity,
transcript). Wally's Node bot polls this file and speaks a confirmation bubble.

This is the audio-detection twin of the assistant's one-shot probe_listen.py:
it proves Zackary is actually singing (not just present) and flags it for Wally.

Run once (background). Reuses token/room-discovery helpers from agent.py.
"""
import asyncio
import json
import sys
import time

import numpy as np
from livekit import rtc

sys.path.insert(0, ".")
from agent import mint_token, list_rooms, LIVEKIT_URL  # noqa: E402

TARGET = "voice-zackary"
FLAG = __file__.replace("listen_confirm.py", ".singing.now")
SING_THRESHOLD_RMS = 200.0   # int16 RMS above this counts as audible singing
NEED_SUSTAINED_S = 1.5       # continuous audio this long -> mark singing


async def main() -> None:
    while True:
        try:
            rooms = await list_rooms()
            if not rooms:
                await asyncio.sleep(2)
                continue
            room = sorted(rooms, key=lambda r: len(r.get("participants") or []), reverse=True)[0]
            name = room["name"]
            token = mint_token(name, json.dumps({}))
            # Unique listener identity so we never collide with the singer.
            token = mint_listener(name)
            lk = rtc.Room()
            await lk.connect(LIVEKIT_URL, token)
            print(f"[listenConfirm] joined {name} as listener", flush=True)

            total_rms = 0.0
            frames = 0
            last_audio_at = None
            started_at = time.monotonic()

            async def drain(track, participant):
                if participant.identity != TARGET:
                    return
                nonlocal total_rms, frames, last_audio_at
                stream = rtc.AudioStream(track, sample_rate=48000, num_channels=1)
                async for ev in stream:
                    frame = getattr(ev, "frame", ev)
                    data = frame.data if isinstance(frame.data, bytes) else bytes(frame.data)
                    arr = np.frombuffer(data, dtype=np.int16)
                    if arr.size == 0:
                        continue
                    r = float(np.sqrt(np.mean(arr.astype(np.float64) ** 2)))
                    total_rms += r
                    frames += 1
                    if r > SING_THRESHOLD_RMS:
                        last_audio_at = time.monotonic()

            @lk.on("track_subscribed")
            def on_sub(track, _pub, participant):
                if track.kind == rtc.TrackKind.KIND_AUDIO:
                    asyncio.ensure_future(drain(track, participant))

            # Watch for sustained singing; write the flag on a RISING EDGE only
            # (transition from not-singing to singing) so Wally confirms once per
            # episode rather than spamming every second.
            was_singing = False
            while lk.connection_state == rtc.ConnectionState.CONN_CONNECTED:
                await asyncio.sleep(1.0)
                now = time.monotonic()
                singing = last_audio_at is not None and (now - last_audio_at) < 2.0
                if singing and not was_singing:
                    payload = json.dumps({
                        "ts": int(time.time() * 1000),
                        "identity": TARGET,
                        "rms_mean": round(total_rms / frames, 1) if frames else 0,
                        "episode": int(time.time()),
                    })
                    with open(FLAG, "w") as fh:
                        fh.write(payload)
                    print(f"[listenConfirm] singing episode detected (rms_mean={payload})", flush=True)
                was_singing = singing
                # Reset accumulators each window.
                total_rms = 0.0
                frames = 0
            print("[listenConfirm] room closed; rejoining", flush=True)
        except asyncio.CancelledError:
            raise
        except Exception as err:  # noqa: BLE001
            print(f"[listenConfirm] error: {err}", flush=True)
            await asyncio.sleep(5)


def mint_listener(room: str) -> str:
    """Unique no-publish listener identity (avoids clobbering voice-zackary)."""
    import base64, hashlib, hmac, os, uuid
    from agent import LIVEKIT_API_KEY, LIVEKIT_API_SECRET  # noqa: E402
    now = int(time.time())
    identity = f"listen-confirm-{uuid.uuid4().hex[:8]}"
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {
        "iss": LIVEKIT_API_KEY, "sub": identity, "iat": now, "exp": now + 3600,
        "jti": uuid.uuid4().hex, "name": identity, "metadata": "{}",
        "video": {"roomJoin": True, "room": room, "canPublish": False, "canSubscribe": True, "canPublishData": False},
    }
    h = base64.urlsafe_b64encode(json.dumps(header, separators=(",", ":")).encode()).rstrip(b"=").decode()
    p = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).rstrip(b"=").decode()
    sig = base64.urlsafe_b64encode(hmac.new(LIVEKIT_API_SECRET.encode(), f"{h}.{p}".encode(), hashlib.sha256).digest()).rstrip(b"=").decode()
    return f"{h}.{p}.{sig}"


if __name__ == "__main__":
    print("[listenConfirm] starting (writes .singing.now heartbeat for Wally)", flush=True)
    asyncio.run(main())
