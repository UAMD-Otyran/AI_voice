const chatterbox = {
  space: new URL("https://resembleai-chatterbox-multilingual-tts.hf.space"),
  route: "generate_tts_audio",
  inputs: (reference, text) => [text, "ru", reference, 0.5, 0.8, 0, 0.5],
};

function qwenProvider(origin, size) {
  return {
    space: new URL(origin),
    route: "generate_voice_clone",
    inputs: (reference, text, transcript) => [reference, transcript, text, "Russian", !transcript, size],
  };
}

const providers = new Map([
  ["chatterbox", chatterbox],
  ["qwen-fast", qwenProvider("https://qwen-qwen3-tts.hf.space", "0.6B")],
  ["qwen", qwenProvider("https://wordercom-qwen3-tts.hf.space", "1.7B")],
]);
const clipRate = 24000;
let cachedReference;

async function extractReference(file, start) {
  const decoder = new AudioContext();
  let recording;
  try {
    recording = await decoder.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error("Браузер не смог извлечь звук. Попробуйте WAV, MP3 или MP4 со звуковой дорожкой.");
  } finally {
    await decoder.close();
  }

  const seconds = Math.min(12, recording.duration - start);
  if (seconds < 3) {
    throw new Error("После указанного момента должно остаться хотя бы 3 секунды записи.");
  }

  const offline = new OfflineAudioContext(1, Math.floor(seconds * clipRate), clipRate);
  const source = offline.createBufferSource();
  source.buffer = recording;
  source.connect(offline.destination);
  source.start(0, start);
  const excerpt = await offline.startRendering();
  return encodeWav(excerpt.getChannelData(0));
}

async function referenceFor(file, start) {
  if (cachedReference?.file === file && cachedReference.start === start) {
    return cachedReference.wav;
  }
  const wav = await extractReference(file, start);
  cachedReference = { file, start, wav };
  return wav;
}

function encodeWav(samples) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  view.setUint32(0, 0x52494646); // RIFF
  view.setUint32(4, buffer.byteLength - 8, true);
  view.setUint32(8, 0x57415645); // WAVE
  view.setUint32(12, 0x666d7420); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, clipRate, true);
  view.setUint32(28, clipRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461); // data
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, sample * (sample < 0 ? 32768 : 32767), true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

async function request(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(180_000) });
  if (response.status === 429) {
    throw new PublicVoiceServiceError("Лимит бесплатного сервиса исчерпан. Попробуйте позже.");
  }
  if (!response.ok) {
    throw new PublicVoiceServiceError(`Бесплатный сервис временно недоступен (HTTP ${response.status}).`);
  }
  return response;
}

export class PublicVoiceServiceError extends Error {}

async function readSynthesisResult(response) {
  if (!response.body) return null;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      const events = (buffer + (value ?? "")).split(/(?:\r\n|\n){2}/);
      buffer = done ? "" : events.pop();
      for (const event of events) {
        const lines = event.split(/\r?\n/);
        const name = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
        if (name === "error") return null;
        if (name === "complete") {
          const payload = lines.filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          return JSON.parse(payload);
        }
      }
      if (done) return null;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export async function generatePublicVoice(file, data, onQueue) {
  const reference = await referenceFor(file, Number(data.get("start")));
  try {
    return await synthesizePublicVoice(reference, data, onQueue);
  } catch (error) {
    if (error instanceof PublicVoiceServiceError) throw error;
    if (error.name === "TimeoutError") {
      throw new PublicVoiceServiceError("Сервис не ответил вовремя.");
    }
    throw new PublicVoiceServiceError("Не удалось получить ответ от сервиса синтеза.");
  }
}

async function synthesizePublicVoice(reference, data, onQueue) {
  const model = data.get("model");
  const transcript = data.get("transcript")?.trim() ?? "";
  const { space, route, inputs } = providers.get(model) ?? chatterbox;
  const api = new URL("/gradio_api/", space);
  const upload = new FormData();
  upload.append("files", reference, "reference.wav");
  const [path] = await (await request(new URL("upload", api), { method: "POST", body: upload })).json();
  if (typeof path !== "string" || !path) throw new PublicVoiceServiceError("Сервис не принял образец голоса.");

  const callUrl = new URL(`call/${route}`, api);
  const referenceFile = { path, orig_name: "reference.wav", meta: { _type: "gradio.FileData" } };
  const response = await request(callUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      data: inputs(referenceFile, data.get("text").trim(), transcript),
    }),
  });
  const { event_id: eventId } = await response.json();
  if (typeof eventId !== "string" || !/^[a-z0-9_-]+$/i.test(eventId)) {
    throw new PublicVoiceServiceError("Сервис не поставил запрос в очередь.");
  }
  onQueue();
  const completed = await readSynthesisResult(await request(`${callUrl}/${eventId}`));
  if (!completed) {
    if (model === "qwen-fast" && !transcript) {
      throw new PublicVoiceServiceError("Qwen не вернул аудио. Можно указать точные слова из образца и попробовать снова.");
    }
    throw new PublicVoiceServiceError(model?.startsWith("qwen") ? "Сервис Qwen не вернул аудио." : "Сервис Chatterbox не вернул аудио.");
  }

  const [audio] = completed;
  if (!audio?.url) throw new PublicVoiceServiceError("Сервис завершил запрос без аудио.");
  const output = new URL(audio.url, space);
  if (output.origin !== space.origin) throw new PublicVoiceServiceError("Сервис вернул неизвестный адрес аудио.");
  const wav = await (await request(output)).blob();
  const header = new DataView(await wav.slice(0, 12).arrayBuffer());
  if (header.byteLength < 12 || header.getUint32(0) !== 0x52494646 || header.getUint32(8) !== 0x57415645) {
    throw new PublicVoiceServiceError("Сервис вернул результат в неизвестном формате.");
  }
  return new Blob([wav], { type: "audio/wav" });
}
