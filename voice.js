import { defaultBackend } from "./config.js";
import { generatePublicVoice, PublicVoiceServiceError } from "./public-voice.js?v=2";

const form = document.querySelector("#voice-form");
const status = document.querySelector("#status");
const result = document.querySelector("#result");
const submit = form.querySelector("button[type=submit]");
const retryChatterbox = document.querySelector("#retry-chatterbox");
const player = result.querySelector("audio");
const download = result.querySelector("a");
const onGitHubPages = location.hostname.endsWith(".github.io");
const mediaInput = document.querySelector("#media");
const preview = document.querySelector("#sample-preview");
const previewStatus = document.querySelector("#preview-status");
const videoPreview = preview.querySelector("video");
const audioPreview = preview.querySelector("audio");
const usePublicService = onGitHubPages && !defaultBackend;
let previewUrl;
let audioUrl;

document.querySelector("#model-settings").hidden = !usePublicService;
const model = document.querySelector("#model");
const transcript = document.querySelector("#transcript-settings");
const transcriptInput = document.querySelector("#transcript");
const providerNotice = document.querySelector("#public-provider");
providerNotice.hidden = !usePublicService;
const serviceNames = {
  chatterbox: "Resemble AI",
  "qwen-fast": "Qwen",
  qwen: "Wordercom",
};

function updateModelSettings() {
  retryChatterbox.hidden = true;
  transcript.hidden = !usePublicService || model.value === "chatterbox";
  transcriptInput.disabled = transcript.hidden;
  if (usePublicService) {
    providerNotice.textContent = `Для озвучки фрагмент записи и текст отправляются в сервис ${serviceNames[model.value]} на Hugging Face. У бесплатного сервиса бывают очереди и лимиты.`;
  }
}
model.addEventListener("change", updateModelSettings);
updateModelSettings();

retryChatterbox.addEventListener("click", () => {
  model.value = "chatterbox";
  updateModelSettings();
  form.requestSubmit(submit);
});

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

async function generatePrivateVoice(data) {
  const url = new URL("/api/generate", onGitHubPages ? defaultBackend : location.origin);
  const response = await fetch(url, { method: "POST", body: data });
  if (!response.ok) {
    const { detail } = await response.json().catch(() => ({}));
    throw new Error(typeof detail === "string" ? detail : `Ошибка сервиса (${response.status}).`);
  }
  if (!response.headers.get("content-type")?.startsWith("audio/wav")) {
    throw new Error("Сервис вернул ответ без аудио.");
  }
  return response.blob();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  retryChatterbox.hidden = true;
  const data = new FormData(form);
  const file = mediaInput.files[0];
  const modelName = usePublicService ? model.selectedOptions[0].textContent : "Chatterbox";
  try {
    if (!file?.size) throw new Error("Выберите аудио или видео.");
    if (file.size > 50 * 1024 * 1024) {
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

    const wav = usePublicService
      ? await generatePublicVoice(file, data, () => {
        status.textContent = `Запрос в очереди ${modelName}. Оставьте страницу открытой.`;
      })
      : await generatePrivateVoice(data);
    audioUrl = URL.createObjectURL(wav);
    player.src = audioUrl;
    download.href = audioUrl;
    result.hidden = false;
    status.textContent = "Озвучка готова.";
  } catch (error) {
    retryChatterbox.hidden = !(
      usePublicService && data.get("model")?.startsWith("qwen") &&
      model.value !== "chatterbox" && error instanceof PublicVoiceServiceError
    );
    if (error.name === "TimeoutError") {
      status.textContent = "Сервис не ответил вовремя. Попробуйте позже.";
    } else {
      status.textContent = error instanceof TypeError
        ? "Не удалось связаться с сервисом синтеза. Попробуйте позже."
        : error.message;
    }
  } finally {
    submit.disabled = false;
  }
});
