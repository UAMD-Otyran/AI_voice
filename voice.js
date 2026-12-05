import { defaultBackend } from "./config.js";

const form = document.querySelector("#voice-form");
const status = document.querySelector("#status");
const result = document.querySelector("#result");
const backend = document.querySelector("#backend");
const connection = document.querySelector("#connection");
const submit = form.querySelector("button");
const player = result.querySelector("audio");
const download = result.querySelector("a");
const onGitHubPages = location.hostname.endsWith(".github.io");
const mediaInput = document.querySelector("#media");
const preview = document.querySelector("#sample-preview");
const previewStatus = document.querySelector("#preview-status");
const videoPreview = preview.querySelector("video");
const audioPreview = preview.querySelector("audio");
const connectionStatus = document.querySelector("#connection-status");
let previewUrl;
let audioUrl;

backend.value = onGitHubPages ? defaultBackend : "";
function updateConnectionStatus() {
  connectionStatus.hidden = !onGitHubPages || !!backend.value.trim();
}
updateConnectionStatus();
backend.addEventListener("input", updateConnectionStatus);

for (const mediaPlayer of [videoPreview, audioPreview]) {
  mediaPlayer.addEventListener("error", () => {
    if (mediaPlayer.hidden) return;
    previewStatus.textContent = "Браузер не смог открыть запись для прослушивания. Попробуйте MP4 или WAV.";
  });
}

mediaInput.addEventListener("change", () => {
  for (const mediaPlayer of [videoPreview, audioPreview]) {
    mediaPlayer.hidden = true;
    mediaPlayer.removeAttribute("src");
    mediaPlayer.load();
  }
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  previewStatus.textContent = "";

  const file = mediaInput.files[0];
  preview.hidden = !file;
  if (!file) return;
  const isVideo = file.type.startsWith("video/") || /\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(file.name);
  const mediaPlayer = isVideo ? videoPreview : audioPreview;
  previewUrl = URL.createObjectURL(file);
  mediaPlayer.src = previewUrl;
  mediaPlayer.hidden = false;
});

function endpoint() {
  if (!backend.value.trim() && !onGitHubPages) {
    return new URL("/api/generate", location.origin);
  }
  if (!backend.value.trim()) {
    connection.open = true;
    backend.focus();
    throw new Error("Укажите HTTPS-адрес сервиса синтеза.");
  }
  const url = new URL(backend.value.trim());
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Укажите HTTPS-адрес сервиса без логина и пароля.");
  }
  return new URL("/api/generate", url);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  try {
    const url = endpoint();
    if (data.get("media").size > 50 * 1024 * 1024) {
      throw new Error("Максимальный размер файла — 50 МБ.");
    }
    if (!data.get("text").trim()) throw new Error("Введите текст для озвучки.");
    submit.disabled = true;
    videoPreview.pause();
    audioPreview.pause();
    result.hidden = true;
    player.removeAttribute("src");
    player.load();
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    status.textContent = "Обрабатываем запись и синтезируем речь. Первый запуск может занять несколько минут.";

    const response = await fetch(url, { method: "POST", body: data });
    if (!response.ok) {
      const { detail } = await response.json().catch(() => ({}));
      throw new Error(typeof detail === "string" ? detail : `Ошибка сервиса (${response.status}).`);
    }
    if (!response.headers.get("content-type")?.startsWith("audio/wav")) {
      throw new Error("Сервис вернул ответ без аудио.");
    }
    audioUrl = URL.createObjectURL(await response.blob());
    player.src = audioUrl;
    download.href = audioUrl;
    result.hidden = false;
    status.textContent = "Озвучка готова.";
  } catch (error) {
    status.textContent = error instanceof TypeError
      ? "Не удалось связаться с сервисом. Проверьте адрес и доступ с GitHub Pages."
      : error.message;
  } finally {
    submit.disabled = false;
  }
});
