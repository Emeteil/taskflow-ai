import asyncio
import os
import secrets
from html import escape
from pathlib import Path
from threading import Thread

import httpx
import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response, WebSocket
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.websockets import WebSocketDisconnect

import stt
from agent import answer
from project import DATA, ROOT, change, empty_project, find, save, state
from stt import prepare_model, transcribe

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["localhost", "127.0.0.1", "testserver"]
    + ([os.environ["PUBLIC_HOST"]] if os.getenv("PUBLIC_HOST") else []),
)
app.mount("/static", StaticFiles(directory=ROOT / "static"))
sessions = set()
clients = set()
seen = set()
lock = asyncio.Lock()


def local(request):
    origin = request.headers.get("origin")
    scheme = "https" if request.url.scheme in ("https", "wss") else "http"
    return not origin or origin == f"{scheme}://{request.headers['host']}"


@app.middleware("http")
async def authorize(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/"):
        if not local(request):
            return Response(status_code=403)
        if path != "/api/login" and request.cookies.get("sid") not in sessions:
            return Response(status_code=401)
    return await call_next(request)


@app.get("/")
async def home():
    return FileResponse(ROOT / "static/index.html")


@app.api_route("/admin", methods=["GET", "POST"])
async def admin(request: Request):
    if os.getenv("APP_MODE", "").lower() != "demo":
        raise HTTPException(404)
    if not local(request):
        raise HTTPException(403)
    if request.cookies.get("sid") not in sessions:
        raise HTTPException(401, "Войдите на главной странице")
    if request.method == "POST":
        async with lock:
            state.clear()
            state.update(empty_project())
            save()
            await emit("project", "reset", "project", "Проект очищен")
        return RedirectResponse("/admin?reset=1", status_code=303)

    vosk = stt.model_name()
    status = "работает" if stt.loaded_model_name == vosk else "не готово"
    router = os.getenv("OPENROUTER_MODEL", "openrouter/free")
    notice = (
        "<p>Проект очищен.</p>" if request.query_params.get("reset") else ""
    )
    return HTMLResponse(f"""<!doctype html>
<html lang="ru"><meta charset="utf-8"><title>Админ Task Flow AI</title>
<h1>Админ Task Flow AI</h1>
{notice}
<p>Распознавание речи (STT): {status}</p>
<p>OpenRouter: {escape(router)}</p>
<p>Vosk: {escape(vosk)}</p>
<form method="post" action="/admin"
 onsubmit="return confirm('Очистить все данные проекта и историю чата?')">
<button>Очистить проект</button>
</form>
<p><a href="/">Вернуться к проекту</a></p>
</html>""")


@app.post("/api/login")
async def login(data: dict, request: Request, response: Response):
    username = os.getenv("ADMIN_USERNAME")
    password = os.getenv("ADMIN_PASSWORD")
    if not username or not password or password == "admin":
        raise HTTPException(
            503, "Задайте ADMIN_USERNAME и новый ADMIN_PASSWORD в .env"
        )
    if data.get("username") != username or not secrets.compare_digest(
        str(data.get("password") or "").encode(), password.encode()
    ):
        raise HTTPException(401, "Неверный логин или пароль")
    sid = secrets.token_urlsafe()
    sessions.add(sid)
    response.set_cookie(
        "sid",
        sid,
        httponly=True,
        samesite="strict",
        secure=request.url.scheme == "https",
    )
    return {"ok": True}


@app.post("/api/logout")
async def logout(request: Request, response: Response):
    sid = request.cookies.get("sid")
    sessions.discard(sid)
    response.delete_cookie("sid")
    for ws in clients.copy():
        if ws.cookies.get("sid") == sid:
            clients.discard(ws)
            await ws.close()
    return {"ok": True}


@app.get("/api/state")
async def project():
    return state


async def emit(kind, op, uid, label, visible=False, request_id=None):
    for ws in clients.copy():
        try:
            await ws.send_json(
                dict(
                    type="state",
                    state=state,
                    kind=kind,
                    op=op,
                    id=uid,
                    label=label,
                    visible=visible,
                    requestId=request_id,
                )
            )
        except (RuntimeError, OSError, WebSocketDisconnect):
            clients.discard(ws)


@app.post("/api/action")
async def action(body: dict):
    try:
        kind, op = body["kind"], body["op"]
        item = change(kind, op, body.get("id"), body.get("data"))
    except (ValueError, KeyError, TypeError) as exc:
        raise HTTPException(400, str(exc)) from exc
    await emit(kind, op, item["id"], item.get("title") or item["name"])
    return state


@app.post("/api/files")
async def upload(name: str, request: Request):
    content = bytearray()
    async for chunk in request.stream():
        content.extend(chunk)
        if len(content) > 5 * 1024**2:
            raise HTTPException(413, "Файл больше 5 МБ")
    uid = secrets.token_hex(12)
    (DATA / uid).write_bytes(content)
    item = {"id": uid, "name": Path(name).name or "file"}
    state["files"].append(item)
    save()
    await emit("files", "create", uid, item["name"])
    return item


@app.get("/api/files/{uid}")
async def download(uid: str):
    try:
        item = find("files", uid)
    except ValueError as exc:
        raise HTTPException(404) from exc
    return FileResponse(
        DATA / uid,
        filename=item["name"],
        media_type="application/octet-stream",
    )


async def chat(ws, message, text):
    uid = message.get("id") or secrets.token_hex()
    if uid in seen:
        return
    seen.add(uid)
    voice = bool(message.get("voice"))
    await ws.send_json(
        dict(type="ack", id=uid, voice=voice, text="Принято, выполняю.")
    )

    async def publish(kind, **fields):
        try:
            await ws.send_json(dict(type=kind, id=uid, **fields))
        except (RuntimeError, OSError, WebSocketDisconnect):
            pass

    async def emit_action(kind, op, record_id, label, visible=False):
        await emit(kind, op, record_id, label, visible, request_id=uid)

    async with lock:
        entry = {"role": "user", "content": text}
        if voice:
            entry["voice"] = True
        state["messages"].append(entry)
        save()
        try:
            reply = await answer(
                message.get("visible") is True, emit_action, publish
            )
        except httpx.HTTPStatusError as exc:
            reply = f"OpenRouter вернул ошибку {exc.response.status_code}."
        except Exception:
            reply = "Нет ответа OpenRouter. Проверьте сеть и модель."
        state["messages"].append({"role": "assistant", "content": reply})
        save()
        await ws.send_json(
            dict(type="answer", id=uid, text=reply, voice=voice)
        )


@app.websocket("/ws/voice")
async def voice(ws: WebSocket):
    sid = ws.cookies.get("sid")
    if sid not in sessions or not local(ws):
        await ws.close(code=1008)
        return
    await transcribe(ws, lambda: sid in sessions)


@app.websocket("/ws")
async def socket(ws: WebSocket):
    sid = ws.cookies.get("sid")
    if sid not in sessions or not local(ws):
        await ws.close(code=1008)
        return

    await ws.accept()
    clients.add(ws)
    try:
        while sid in sessions:
            message = await ws.receive_json()
            text = str(message.get("text", "")).strip()
            if message.get("type") == "interim":
                await ws.send_json({"type": "interim", "text": text})
            elif message.get("type") == "chat" and text:
                await chat(ws, message, text)
    except (WebSocketDisconnect, RuntimeError, OSError):
        pass
    finally:
        clients.discard(ws)


if __name__ == "__main__":
    Thread(target=prepare_model, daemon=True).start()
    uvicorn.run(
        app,
        host=os.getenv("HOST") if os.getenv("HOST") else "127.0.0.1",
        port=int(os.getenv("PORT")) if os.getenv("PORT") else 8927,
    )
