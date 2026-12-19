const $ = (selector) => document.querySelector(selector);
const statuses = { todo: "К выполнению", doing: "В работе", done: "Готово" };
const state = { tasks: [], people: [], teams: [], files: [], messages: [] };
let socket;
let activeView = "board";
let editing = null;
let queue = Promise.resolve();
let noticeTimer;
function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );
}

function nameOf(kind, id) {
  return state[kind].find((item) => item.id === id)?.name || "";
}

function notify(message) {
  const box = $("#notice");
  box.textContent = message;
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    box.hidden = true;
  }, 3500);
}

async function request(path, options = {}) {
  const response = await fetch(path, options);
  if (response.status === 401 && path !== "/api/login") {
    showLogin();
    throw new Error("Требуется вход");
  }
  if (!response.ok) {
    let detail = "Ошибка запроса";
    try {
      const body = await response.json();
      detail = typeof body.detail === "string" ? body.detail : detail;
    } catch {}
    throw new Error(detail);
  }
  return response.status === 204 ? null : response.json();
}

function post(path, body) {
  return request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function showLogin() {
  $("#login-form").reset();
  voiceMode.stop();
  stopReading();
  hideIntro();
  $("#login").hidden = false;
  $("#shell").hidden = true;
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
}

function showApp() {
  $("#login").hidden = true;
  $("#shell").hidden = false;
  switchView("board");
  showIntro();
}

function applyState(data) {
  for (const key of ["tasks", "people", "teams", "files"]) {
    if (Array.isArray(data[key])) state[key] = data[key];
  }
  if (data.project) {
    state.project = data.project;
    const button = $("#project-name");
    button.textContent = data.project.context
      ? "Проект · " + data.project.context
      : "Контекст проекта";
    button.title = data.project.context || "Изменить контекст проекта";
  }
  if (data.demo !== undefined) state.demo = data.demo;
  render();
}

function render() {
  renderBoard();
  renderPeople();
  renderFiles();
  renderGantt();
}

function options(items, selected = "", blank = "Не назначено") {
  return (
    `<option value="">${escapeHtml(blank)}</option>` +
    items
      .map(
        (item) =>
          `<option value="${escapeHtml(item.id)}" ${item.id === selected ? "selected" : ""}>${escapeHtml(item.name)}</option>`,
      )
      .join("")
  );
}

function renderBoard() {
  const filter = $("#assignee-filter");
  const selected = filter.value;
  filter.innerHTML = options(state.people, selected, "Все исполнители");
  const query = $("#search").value.trim().toLowerCase();
  const tasks = state.tasks.filter(
    (task) =>
      (!selected || task.person === selected) &&
      (!query ||
        `${task.title} ${task.description}`.toLowerCase().includes(query)),
  );

  $("#board").innerHTML = Object.entries(statuses)
    .map(([status, title]) => {
      const list = tasks.filter((task) => task.status === status);
      return `<section class="column ${status}" data-status="${status}">
      <div class="column-head"><span class="status-dot"></span>${title}<span class="count">${list.length}</span></div>
      ${list.map(taskCard).join("")}
    </section>`;
    })
    .join("");
}

function note(item) {
  const text = escapeHtml(item.context);
  return text ? `<small class="note" title="${text}">${text}</small>` : "";
}

function taskCard(task) {
  const tags = [
    nameOf("people", task.person),
    nameOf("teams", task.team),
    task.end ? `До ${task.end}` : "",
    task.links?.length ? `Связей: ${task.links.length}` : "",
    task.blockers?.length ? "Есть блокер" : "",
  ].filter(Boolean);
  return `<article class="task" tabindex="0" role="button" draggable="true" data-task="${escapeHtml(task.id)}">
    <div class="task-title">${escapeHtml(task.title)}</div>
    ${note(task)}<div class="task-meta">${tags.map((tag) => `<span class="tag ${tag === "Есть блокер" ? "blocked" : ""}">${escapeHtml(tag)}</span>`).join("")}</div>
  </article>`;
}

function renderPeople() {
  $("#people").innerHTML =
    `<h2>Команды</h2>` +
    (state.teams
      .map(
        (team) =>
          `<div class="panel-row" data-record="${escapeHtml(team.id)}"><span>${escapeHtml(team.name)}</span><button data-edit="teams" data-id="${escapeHtml(team.id)}">Изменить</button></div>`,
      )
      .join("") || '<p class="muted">Команд пока нет</p>') +
    `<h2 style="margin-top:20px">Сотрудники</h2>` +
    (state.people
      .map(
        (person) =>
          `<div class="panel-row" data-record="${escapeHtml(person.id)}"><span>${escapeHtml(person.name)} <small>${escapeHtml(nameOf("teams", person.team))}</small>${note(person)}</span><button data-edit="people" data-id="${escapeHtml(person.id)}">Изменить</button></div>`,
      )
      .join("") || '<p class="muted">Сотрудников пока нет</p>');
}

function renderFiles() {
  $("#files").innerHTML =
    state.files
      .map(
        (file) =>
          `<div class="panel-row" data-record="${escapeHtml(file.id)}"><span>${escapeHtml(file.name)}</span><a href="/api/files/${encodeURIComponent(file.id)}">Скачать</a></div>`,
      )
      .join("") || '<p class="muted">Загрузите файл для анализа агентом.</p>';
}

function renderGantt() {
  const tasks = state.tasks.filter(
    (task) =>
      task.start && task.end && Date.parse(task.end) >= Date.parse(task.start),
  );
  if (!tasks.length) {
    $("#gantt").innerHTML =
      '<p class="muted">Укажите начало и конец задач для диаграммы.</p>';
    return;
  }
  const start = Math.min(...tasks.map((task) => Date.parse(task.start)));
  const end = Math.max(...tasks.map((task) => Date.parse(task.end))) + 86400000;
  const span = end - start;
  const date = (value) => new Date(value).toLocaleDateString("ru-RU");

  $("#gantt").innerHTML =
    `<p class="muted">${date(start)} — ${date(end - 86400000)}</p>` +
    tasks
      .map((task) => {
        const left = ((Date.parse(task.start) - start) / span) * 100;
        const width =
          ((Date.parse(task.end) + 86400000 - Date.parse(task.start)) / span) *
          100;
        return `<div class="gantt-row"><span>${escapeHtml(task.title)}</span><div class="gantt-track">
        <div class="gantt-bar ${task.status === "done" ? "done" : ""}" style="left:${left}%;width:${width}%" title="${escapeHtml(task.start)} — ${escapeHtml(task.end)}"></div>
      </div></div>`;
      })
      .join("");
}

const markdown = window.markdownit?.({ html: false, breaks: true });
if (markdown) markdown.disable("image");

function message(role, content, voice = false) {
  const element = document.createElement("div");
  element.className = `message ${role}`;
  const body = document.createElement("div");
  body.className = "message-body";
  if (markdown && role !== "action") body.innerHTML = markdown.render(content);
  else body.textContent = content;
  if (voice) {
    const badge = document.createElement("small");
    badge.className = "dictated-badge";
    badge.textContent = "🎙 Голосом";
    element.append(badge);
  }
  element.append(body);
  if (role !== "action") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "read-message";
    setReadButton(button, false);
    button.onclick = () =>
      readMessage(button, body.innerText || body.textContent);
    element.append(button);
  }
  $("#messages").append(element);
  $("#messages").scrollTop = $("#messages").scrollHeight;
  return element;
}

const liveReplies = new Map();
const toolNames = {
  batch: "Изменение проекта",
  read_file: "Чтение файла",
  project_state: "Чтение состояния проекта",
};

function showProgress(data) {
  let reply = liveReplies.get(data.id);
  if (!reply) {
    const element = document.createElement("div");
    element.className = "message assistant";
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Действия агента";
    details.hidden = true;
    details.open = true;
    details.append(summary);
    const tools = document.createElement("ol");
    tools.className = "agent-tools";
    details.append(tools);
    const body = document.createElement("div");
    body.className = "message-body";
    body.textContent = "Агент отвечает…";
    element.append(details, body);
    $("#messages").append(element);
    reply = { element, body, details, summary, tools, text: "" };
    liveReplies.set(data.id, reply);
  }
  if (data.type === "delta") {
    reply.text += data.text;
    reply.body.classList.add("streaming");
    reply.body.textContent = reply.text;
  } else if (data.type === "phase") {
    reply.text = "";
    reply.body.textContent = "Агент выполняет действия…";
    if (data.text.trim()) {
      reply.details.hidden = false;
      const note = document.createElement("li");
      note.textContent = data.text;
      reply.tools.append(note);
    }
  } else if (data.type === "tool") {
    reply.details.hidden = false;
    const label = toolNames[data.name] || data.name;
    reply.summary.textContent = `Действия агента · ${label} · ${data.status === "running" ? "выполняется" : data.errors ? "с ошибками" : "готово"}`;
    if (data.status === "running") {
      const row = document.createElement("li");
      row.textContent = `${label} — выполняется`;
      reply.tools.append(row);
    } else {
      const row = reply.tools.lastElementChild;
      if (row)
        row.firstChild.textContent = data.errors
          ? `${label} — ошибок: ${data.errors}`
          : `${label} — готово${data.count ? ` (${data.count} операций)` : ""}`;
    }
  }
  $("#messages").scrollTop = $("#messages").scrollHeight;
}

function finishReply(data) {
  const reply = liveReplies.get(data.id);
  const completed = message("assistant", data.text);
  if (reply) {
    if (!reply.details.hidden) completed.prepend(reply.details);
    reply.element.replaceWith(completed);
    liveReplies.delete(data.id);
  }
  if (data.voice) completed.querySelector(".read-message").click();
  $("#messages").scrollTop = $("#messages").scrollHeight;
}

function switchView(view) {
  activeView = view;
  document.querySelectorAll(".view").forEach((section) => {
    section.hidden = section.id !== `${view}-view`;
  });
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.classList.toggle("selected", button.dataset.view === view);
  });
}

async function action(kind, op, id, data) {
  const result = await post("/api/action", { kind, op, id, data });
  applyState(result);
  notify("Изменения сохранены");
}

function field(label, name, value = "", type = "text", required = false) {
  return `<label>${label}<input name="${name}" type="${type}" value="${escapeHtml(value)}" ${required ? "required" : ""}></label>`;
}

function selectField(label, name, items, selected, blank) {
  return `<label>${label}<select name="${name}">${options(items, selected, blank)}</select></label>`;
}

function multiField(label, name, selected, currentId) {
  return `<label>${label}<select name="${name}" multiple>${state.tasks
    .filter((task) => task.id !== currentId)
    .map(
      (task) =>
        `<option value="${escapeHtml(task.id)}" ${selected?.includes(task.id) ? "selected" : ""}>${escapeHtml(task.title)}</option>`,
    )
    .join("")}</select></label>`;
}

function openEditor(kind, id = "") {
  const item =
    kind === "project"
      ? state.project
      : state[kind].find((entry) => entry.id === id) || {};
  editing = { kind, id };
  const names = {
    tasks: "задачу",
    people: "сотрудника",
    teams: "команду",
    project: "контекст проекта",
  };
  $("#editor-title").textContent =
    `${id ? "Изменить" : "Создать"} ${names[kind]}`;
  $("#delete-item").hidden = !id || kind === "project";
  let fields = "";
  if (kind === "tasks") {
    fields =
      field("Название", "title", item.title, "text", true) +
      `<label>Описание<textarea name="description" rows="3">${escapeHtml(item.description)}</textarea></label>` +
      `<label>Статус<select name="status">${Object.entries(statuses)
        .map(
          ([key, title]) =>
            `<option value="${key}" ${key === (item.status || "todo") ? "selected" : ""}>${title}</option>`,
        )
        .join("")}</select></label>` +
      selectField("Команда", "team", state.teams, item.team) +
      selectField("Исполнитель", "person", state.people, item.person) +
      field("Начало", "start", item.start, "date") +
      field("Срок", "end", item.end, "date") +
      multiField("Связанные задачи", "links", item.links, id) +
      multiField("Блокеры", "blockers", item.blockers, id);
  } else if (kind !== "project") {
    fields = field("Название", "name", item.name, "text", true);
    if (kind === "people")
      fields += selectField("Команда", "team", state.teams, item.team);
  }
  if (kind !== "teams")
    fields += `<label>Контекст<textarea name="context" rows="3" placeholder="Заметка для агента">${escapeHtml(item.context)}</textarea></label>`;

  $("#editor-fields").innerHTML = fields;
  $("#editor").showModal();
}

function sendSocket(payload) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    notify("Нет соединения с агентом");
    return false;
  }
  socket.send(JSON.stringify(payload));
  return true;
}

function sendChat(text, voice = false) {
  text = text.trim();
  if (!text) return;
  const id = globalThis.crypto?.randomUUID?.() || String(Date.now());
  if (
    !sendSocket({
      type: "chat",
      text,
      visible: $("#visible").checked,
      voice,
      id,
    })
  )
    return;
  message("user", text, voice);
  $("#chat-input").value = "";
  return id;
}

function recordTarget(kind, id) {
  const selector = kind === "tasks" ? "data-task" : "data-record";
  return id
    ? document.querySelector(`[${selector}="${CSS.escape(String(id))}"]`)
    : null;
}

function showKind(kind) {
  const views = {
    tasks: "board",
    people: "people",
    teams: "people",
    files: "files",
  };
  if (views[kind]) switchView(views[kind]);
}

async function displayChange(data) {
  if (!data.visible) {
    applyState(data.state);
    return;
  }

  showKind(data.kind);
  const previous = recordTarget(data.kind, data.id);
  const rect = previous?.getBoundingClientRect();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const duration = reduced ? 0 : 550;
  if (data.op === "delete" && previous) {
    await previous.animate(
      [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "translateX(20px) scale(.96)" },
      ],
      { duration, easing: "cubic-bezier(.7,0,.84,0)", fill: "forwards" },
    ).finished;
  }

  applyState(data.state);

  const target = recordTarget(data.kind, data.id);
  if (target && data.op !== "delete") {
    target.scrollIntoView({
      block: "nearest",
      behavior: reduced ? "instant" : "smooth",
    });
    const next = target.getBoundingClientRect();
    const frames =
      data.op === "create"
        ? [
            { opacity: 0, transform: "translateY(14px) scale(.96)" },
            { opacity: 1, transform: "none" },
          ]
        : rect
          ? [
              {
                transform: `translate(${rect.left - next.left}px, ${rect.top - next.top}px)`,
                background: "#d8e8ff",
              },
              { transform: "none", background: "#ffffff" },
            ]
          : [{ background: "#d8e8ff" }, { background: "#ffffff" }];
    const easing =
      data.op === "create"
        ? "cubic-bezier(.16,1,.3,1)"
        : "cubic-bezier(.22,.7,.25,1)";
    await target.animate(frames, { duration, easing }).finished;
  } else if (data.op === "read" && duration) {
    await new Promise((resolve) => setTimeout(resolve, duration));
  }
}

function connect() {
  if (
    socket &&
    [WebSocket.OPEN, WebSocket.CONNECTING].includes(socket.readyState)
  )
    return;
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${protocol}//${location.host}/ws`);
  socket.onopen = () => {
    $("#connection").textContent = "На связи";
    $("#connection").classList.add("online");
  };
  socket.onclose = () => {
    voiceMode.stop(
      "Связь прервана. После подключения включите микрофон снова.",
    );
    for (const [id, reply] of liveReplies) {
      finishReply({ id, text: reply.text || "Соединение прервано." });
    }
    $("#connection").textContent = "Нет связи";
    $("#connection").classList.remove("online");
    if (!$("#shell").hidden)
      setTimeout(() => {
        if (!$("#shell").hidden) connect();
      }, 2500);
  };
  socket.onmessage = (event) => {
    const data = JSON.parse(event.data);
    if (data.type === "state") {
      const current = liveReplies.get(data.requestId);
      if (data.visible && current) {
        const tool = current.tools.lastElementChild;
        if (tool) {
          let steps = tool.querySelector("ul");
          if (!steps) {
            steps = document.createElement("ul");
            tool.append(steps);
          }
          const step = document.createElement("li");
          step.textContent = data.label || "Изменение проекта";
          steps.append(step);
        }
      }
      queue = queue
        .then(() => displayChange(data))
        .catch(() => notify("Ошибка отображения изменений"));
    } else if (data.type === "answer") {
      finishReply(data);
    } else if (["ack", "delta", "tool", "phase"].includes(data.type)) {
      showProgress(data);
    } else if (data.type === "error") {
      message("assistant", data.text || "Ошибка агента");
    }
  };
}

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    await post("/api/login", data);
    $("#login-form").reset();
    await load();
  } catch (error) {
    $("#login-error").textContent = error.message;
  }
});

$("#logout").onclick = async () => {
  try {
    await post("/api/logout", {});
  } catch {}
  showLogin();
};

$("#navigation").onclick = (event) => {
  const button = event.target.closest("[data-view]");
  if (button) switchView(button.dataset.view);
};

$("#search").oninput = renderBoard;
$("#assignee-filter").onchange = renderBoard;
$("#project-name").onclick = () => openEditor("project", "project");
$("#new-task").onclick = () => openEditor("tasks");
$("#new-team").onclick = () => openEditor("teams");
$("#new-person").onclick = () => openEditor("people");
$("#people").onclick = (event) => {
  const button = event.target.closest("[data-edit]");
  if (button) openEditor(button.dataset.edit, button.dataset.id);
};

$("#board").onclick = (event) => {
  const card = event.target.closest("[data-task]");
  if (card) openEditor("tasks", card.dataset.task);
};
$("#board").onkeydown = (event) => {
  if (event.key === "Enter" || event.key === " ") {
    const card = event.target.closest("[data-task]");
    if (card) {
      event.preventDefault();
      openEditor("tasks", card.dataset.task);
    }
  }
};
$("#board").ondragstart = (event) => {
  const card = event.target.closest("[data-task]");
  if (card) event.dataTransfer.setData("text/plain", card.dataset.task);
};
$("#board").ondragover = (event) => {
  const column = event.target.closest("[data-status]");
  if (column) {
    event.preventDefault();
    document
      .querySelectorAll(".drop-target")
      .forEach((item) => item.classList.remove("drop-target"));
    column.classList.add("drop-target");
  }
};
$("#board").ondragleave = (event) => {
  if (!$("#board").contains(event.relatedTarget)) {
    document
      .querySelectorAll(".drop-target")
      .forEach((item) => item.classList.remove("drop-target"));
  }
};
$("#board").ondrop = async (event) => {
  event.preventDefault();
  const column = event.target.closest("[data-status]");
  const id = event.dataTransfer.getData("text/plain");
  document
    .querySelectorAll(".drop-target")
    .forEach((item) => item.classList.remove("drop-target"));
  if (!column || !state.tasks.some((task) => task.id === id)) return;
  try {
    await action("tasks", "update", id, { status: column.dataset.status });
  } catch (error) {
    notify(error.message);
  }
};

$("#close-editor").onclick = () => $("#editor").close();
$("#editor-form").onsubmit = async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  if (editing.kind === "tasks") {
    data.links = Array.from(
      form.elements.links.selectedOptions,
      (option) => option.value,
    );
    data.blockers = Array.from(
      form.elements.blockers.selectedOptions,
      (option) => option.value,
    );
    if (data.start && data.end && data.end < data.start) {
      notify("Срок должен быть не раньше начала");
      return;
    }
  }
  try {
    await action(
      editing.kind,
      editing.id ? "update" : "create",
      editing.id,
      data,
    );
    $("#editor").close();
  } catch (error) {
    notify(error.message);
  }
};

$("#delete-item").onclick = async () => {
  if (!confirm("Удалить запись?")) return;
  try {
    await action(editing.kind, "delete", editing.id);
    $("#editor").close();
  } catch (error) {
    notify(error.message);
  }
};

$("#upload-button").onclick = () => $("#file-input").click();
$("#file-input").onchange = async (event) => {
  for (const file of event.target.files) {
    try {
      const result = await request(
        `/api/files?name=${encodeURIComponent(file.name)}`,
        { method: "POST", body: file },
      );
      if (!state.files.some((item) => item.id === result.id)) {
        state.files.push(result);
        renderFiles();
      }
      notify("Файл загружен");
    } catch (error) {
      notify(error.message);
    }
  }
  event.target.value = "";
};

$("#chat-form").onsubmit = (event) => {
  event.preventDefault();
  if (!voiceMode.finish(true)) sendChat($("#chat-input").value);
};
$("#chat-input").onkeydown = (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    $("#chat-form").requestSubmit();
  }
};
async function load() {
  const data = await request("/api/state");
  applyState(data);
  showApp();
  liveReplies.clear();
  $("#messages").replaceChildren();
  if (data.messages?.length) {
    data.messages.forEach((entry) =>
      message(entry.role, entry.content, entry.voice),
    );
  } else {
    message(
      "assistant",
      "Здравствуйте! Я помогу с задачами и файлами. Спросите «Расскажи, что ты можешь» или задайте цель, например «Покажи на доске, как организовать открытие магазина». Микрофон заполняет поле ввода. Здесь можно имитировать сообщение сотрудника о занятости или отказе от задачи.",
    );
  }
  connect();
}

const voiceMode = initVoice();
load().catch((error) => {
  showLogin();
  if (error.message !== "Требуется вход")
    $("#login-error").textContent = error.message;
});
