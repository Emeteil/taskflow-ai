import json
import os
from datetime import date
from pathlib import Path
from secrets import token_hex
from typing import Literal

from dotenv import load_dotenv
from pydantic import BaseModel, ConfigDict, Field

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")
DATA = ROOT / "data"
DATA.mkdir(exist_ok=True)
FILE = DATA / "project.json"
DEMO = os.getenv("APP_MODE", "demo").lower() == "demo"


def empty_project():
    keys = ("tasks", "teams", "people", "files", "messages")
    return dict(
        {key: [] for key in keys},
        project={"id": "project", "name": "Проект", "context": ""},
        demo=DEMO,
    )


state = (
    json.loads(FILE.read_text("utf8")) if FILE.exists() else empty_project()
)
state["demo"] = DEMO
state.setdefault("project", {"id": "project", "name": "Проект", "context": ""})
for row in state["tasks"] + state["people"]:
    row.setdefault("context", "")


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Team(Record):
    name: str = Field(min_length=1, max_length=120)


class Context(Record):
    context: str = ""


class Person(Team, Context):
    team: str = ""


class Task(Context):
    title: str = Field(min_length=1, max_length=250)
    description: str = ""
    status: Literal["todo", "doing", "done"] = "todo"
    team: str = ""
    person: str = ""
    start: str = ""
    end: str = ""
    links: list[str] = []
    blockers: list[str] = []


models = {"teams": Team, "people": Person, "tasks": Task}


def save():
    temp = FILE.with_suffix(".tmp")
    temp.write_text(json.dumps(state, ensure_ascii=False, indent=2), "utf8")
    temp.replace(FILE)


def find(kind, uid):
    for item in state[kind]:
        if item["id"] == uid:
            return item
    raise ValueError(f"Нет записи {kind} {uid}")


def validate(kind, item, uid):
    if item.get("team"):
        find("teams", item["team"])
    if kind != "tasks":
        return
    if item["person"]:
        find("people", item["person"])
    for key in ("start", "end"):
        if item[key]:
            item[key] = date.fromisoformat(item[key]).isoformat()

    if item["end"] and item["start"] > item["end"]:
        raise ValueError("Начало позже срока")
    for ref in item["links"] + item["blockers"]:
        find("tasks", ref)
        if ref == uid:
            raise ValueError("Ссылка на себя")

    pending = item["blockers"].copy()
    visited = set()
    while pending:
        ref = pending.pop()
        if ref == uid:
            raise ValueError("Цикл блокировок")
        if ref not in visited:
            visited.add(ref)
            pending.extend(find("tasks", ref)["blockers"])


def change(kind, op, id="", data=None, agent=False):
    if kind == "project" and op == "update":
        note = Context.model_validate(data)
        state["project"].update(note.model_dump(exclude_unset=True))
        save()
        return state["project"]

    if kind not in models or op not in ("create", "update", "delete"):
        raise ValueError("Неизвестная операция")
    if agent and not DEMO and kind == "people" and op == "create":
        raise ValueError("В production создание сотрудников запрещено")
    rows = state[kind]
    old = {} if op == "create" else find(kind, id)
    uid = old.get("id") or token_hex(6)
    if op == "delete":
        rows.remove(old)
        for row in state["tasks"] + state["people"]:
            for key in ("person", "team"):
                if row.get(key) == uid:
                    row[key] = ""
            for key in ("links", "blockers"):
                if uid in row.get(key, []):
                    row[key] = [v for v in row[key] if v != uid]
        item = old
    else:
        fields = {k: v for k, v in old.items() if k != "id"}
        fields.update(data or {})
        item = models[kind].model_validate(fields).model_dump()
        validate(kind, item, uid)
        item["id"] = uid
        if old:
            old.update(item)
        else:
            rows.append(item)

    save()
    return item
