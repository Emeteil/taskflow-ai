import asyncio
import json
import os
from functools import lru_cache
from shutil import copyfileobj
from tempfile import TemporaryDirectory
from threading import Lock
from urllib.request import urlopen
from zipfile import BadZipFile, ZipFile

from starlette.websockets import WebSocketDisconnect

from project import DATA


FULL_MODEL = "vosk-model-ru-0.42"
SMALL_MODEL = "vosk-model-small-ru-0.22"
load_lock = Lock()
loaded_model_name = None


def installed(name):
    path = DATA / name
    return (path / "am" / "final.mdl").is_file() and (
        path / "conf" / "model.conf"
    ).is_file()


def download_model():
    if os.getenv("VOSK_MODEL") or installed(FULL_MODEL):
        return
    print("Скачиваю русскую модель Vosk (1,8 ГБ)…", flush=True)
    try:
        with TemporaryDirectory(dir=DATA) as folder:
            staging = DATA / folder
            archive = staging / "model.zip"
            url = f"https://alphacephei.com/vosk/models/{FULL_MODEL}.zip"
            with urlopen(url, timeout=60) as response, archive.open(
                "wb"
            ) as output:
                copyfileobj(response, output, length=1024 * 1024)
            with ZipFile(archive) as source:
                source.extractall(staging)
            (staging / FULL_MODEL).rename(DATA / FULL_MODEL)
        print("Русская модель Vosk готова.", flush=True)
    except OSError as exc:
        print(f"Не удалось скачать модель Vosk: {exc}", flush=True)
    except BadZipFile:
        print("Архив модели Vosk повреждён.", flush=True)


@lru_cache(maxsize=1)
def model(name):
    global loaded_model_name
    from vosk import Model, SetLogLevel

    SetLogLevel(-1)
    loaded = Model(os.path.relpath(DATA / name))
    loaded_model_name = name
    print(
        f"Модель Vosk {name} загружена в память и готова к работе.", flush=True
    )
    return loaded


def model_name():
    return os.getenv("VOSK_MODEL") or (
        FULL_MODEL if installed(FULL_MODEL) else SMALL_MODEL
    )


def load_model(name):
    with load_lock:
        return model(name)


def prepare_model():
    download_model()
    name = model_name()
    if not installed(name):
        return
    try:
        load_model(name)
    except Exception as exc:
        print(f"Не удалось загрузить Vosk: {exc}", flush=True)


def recognize(reader, audio):
    if reader.AcceptWaveform(audio):
        return "final", json.loads(reader.Result())["text"]
    return "partial", json.loads(reader.PartialResult())["partial"]


async def transcribe(ws, active):
    await ws.accept()
    try:
        try:
            from vosk import KaldiRecognizer

            rate = int(ws.query_params.get("rate", "16000"))
            if not 16000 <= rate <= 96000:
                raise ValueError
            name = model_name()
            if not installed(name):
                await ws.send_json(
                    dict(
                        type="error",
                        text="Модель Vosk ещё не установлена. "
                        "Проверьте консоль сервера.",
                    )
                )
                await ws.close()
                return
            await ws.send_json({"type": "loading"})
            loaded = await asyncio.to_thread(load_model, name)
            reader = KaldiRecognizer(loaded, rate)
        except Exception:
            await ws.send_json(
                dict(
                    type="error",
                    text="Распознавание недоступно. Проверьте установку Vosk.",
                )
            )
            await ws.close()
            return
        await ws.send_json({"type": "ready"})
        previous = ""
        while active():
            event = await asyncio.wait_for(ws.receive(), timeout=20)
            if event["type"] == "websocket.disconnect":
                return
            if not active():
                break
            if event.get("text") == "finish":
                text = json.loads(reader.FinalResult())["text"]
                if text or previous:
                    await ws.send_json(
                        dict(type="final", text=text or previous)
                    )
                await ws.send_json({"type": "done"})
                break
            audio = event.get("bytes", b"")
            if not active() or not 0 < len(audio) <= 32768 or len(audio) % 2:
                break
            kind, text = await asyncio.to_thread(recognize, reader, audio)
            if kind == "final":
                if text or previous:
                    await ws.send_json(dict(type=kind, text=text or previous))
                previous = ""
            if kind == "partial" and text != previous:
                previous = text
                await ws.send_json(dict(type=kind, text=text))
    except WebSocketDisconnect:
        return
    except (TimeoutError, RuntimeError, KeyError):
        pass

    await ws.close()
