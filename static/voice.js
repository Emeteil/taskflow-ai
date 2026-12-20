function initVoice() {
  const button = $("#mic");
  const status = $("#voice-status");
  const field = $("#chat-input");
  let session;

  function stop(reason = "") {
    if (!session) return;
    const current = session;
    session = null;
    clearTimeout(current.timer);
    current.channel?.close();
    current.stream?.getTracks().forEach((track) => track.stop());
    current.audio?.close().catch(() => {});
    field.readOnly = false;
    button.disabled = false;
    button.setAttribute("aria-pressed", "false");
    button.title = "Начать диктовку";
    button.setAttribute("aria-label", button.title);
    status.textContent = reason;
    if (current.send && reason !== "")
      sendChat(field.value, field.value !== current.base);
  }

  async function start() {
    stopReading();
    const current = { base: field.value, text: "", ready: false };
    session = current;
    field.readOnly = true;
    button.setAttribute("aria-pressed", "true");
    button.title = "Остановить диктовку";
    button.setAttribute("aria-label", button.title);
    status.textContent = "Подключаю микрофон…";
    current.timer = setTimeout(
      () => stop("Микрофон или сервер не ответил."),
      45000,
    );
    try {
      const audio = (current.audio = new AudioContext({ sampleRate: 16000 }));
      await audio.resume();
      if (session !== current) return;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true },
      });
      if (session !== current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      current.stream = stream;
      await audio.audioWorklet.addModule("/static/voice-capture.js");
      if (session !== current) return;

      const capture = (current.capture = new AudioWorkletNode(
        audio,
        "voice-capture",
      ));
      const source = audio.createMediaStreamSource(stream);
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const channel = (current.channel = new WebSocket(
        `${protocol}//${location.host}/ws/voice?rate=${audio.sampleRate}`,
      ));
      channel.onclose = () => {
        if (session === current) stop("Связь с распознаванием прервана.");
      };
      capture.port.onmessage = ({ data }) => {
        if (session !== current || channel.readyState !== WebSocket.OPEN)
          return;
        if (data === "finish") return channel.send("finish");
        if (channel.bufferedAmount > 64000)
          return stop("Распознавание не успевает принимать звук.");
        channel.send(data);
      };

      channel.onmessage = ({ data }) => {
        if (session !== current) return;
        const event = JSON.parse(data);
        if (event.type === "error") return stop(event.text);
        if (event.type === "loading") {
          status.textContent = "Загружаю модель Vosk…";
          clearTimeout(current.timer);
          current.timer = setTimeout(() => stop("Модель не ответила."), 240000);
        } else if (event.type === "ready") {
          clearTimeout(current.timer);
          current.ready = true;
          status.textContent = "Диктовка включена";
          source.connect(capture).connect(audio.destination);
        } else if (event.type === "done") {
          stop("Диктовка завершена");
          field.focus();
        } else if (event.type === "partial" || event.type === "final") {
          if (event.type === "final")
            current.text = [current.text, event.text].filter(Boolean).join(" ");
          const dictated = [
            current.text,
            event.type === "partial" ? event.text : "",
          ]
            .filter(Boolean)
            .join(" ");
          field.value = dictated
            ? current.base +
              (current.base && !/\s$/.test(current.base) ? " " : "") +
              dictated
            : current.base;
          field.scrollTop = field.scrollHeight;
        }
      };
    } catch (error) {
      if (session !== current) return;
      stop(
        error.name === "NotAllowedError"
          ? "Разрешите доступ к микрофону для этого сайта."
          : "Микрофон недоступен. Проверьте устройство ввода.",
      );
    }
  }

  button.disabled =
    !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode;
  if (button.disabled)
    status.textContent =
      "Диктовка недоступна в этом браузере или по этому адресу.";

  function finish(send = false) {
    if (!session) return false;
    session.send ||= send;
    if (session.finishing) return true;
    if (!session.ready) {
      stop("Диктовка завершена");
      return true;
    }
    session.finishing = true;
    button.disabled = true;
    status.textContent = "Завершаю распознавание…";
    session.capture.port.postMessage("finish");
    session.stream.getTracks().forEach((track) => track.stop());
    session.timer = setTimeout(() => stop("Сохранён полученный текст."), 5000);
    return true;
  }

  button.onclick = () => {
    if (!finish()) start();
  };
  window.addEventListener("pagehide", () => stop());
  return { stop, finish };
}

let playback;

function setReadButton(button, playing) {
  button.textContent = playing ? "■" : "🔊";
  button.title = playing ? "Остановить чтение" : "Прочитать";
  button.setAttribute("aria-label", button.title);
}

function stopReading() {
  const current = playback;
  if (!current) return;
  playback = null;
  setReadButton(current.button, false);
  window.speechSynthesis.cancel();
}

function readMessage(button, text) {
  if (playback?.button === button) return stopReading();
  const synth = window.speechSynthesis;
  if (!synth || !window.SpeechSynthesisUtterance)
    return notify("Озвучка недоступна в этом браузере.");
  if ($("#chat-input").readOnly) return notify("Сначала завершите диктовку.");
  stopReading();
  const parts = text.trim().match(/.{1,180}(?:\s|$)|.{1,180}/gsu) || [];
  if (!parts.length) return;
  const current = { button };
  playback = current;
  setReadButton(button, true);
  const voice = synth.getVoices().find((item) => item.lang === "ru-RU");
  function next() {
    if (playback !== current) return;
    if (!parts.length) {
      playback = null;
      setReadButton(button, false);
      return;
    }
    const line = new SpeechSynthesisUtterance(parts.shift());
    line.lang = "ru-RU";
    // line.rate = 2.3;
    line.rate = 1;
    if (voice) line.voice = voice;
    line.onend = next;
    line.onerror = ({ error }) => {
      if (playback !== current) return;
      stopReading();
      if (!["canceled", "interrupted"].includes(error))
        notify("Не удалось прочитать сообщение.");
    };
    synth.speak(line);
  }
  next();
}
