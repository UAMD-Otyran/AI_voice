import os
import shutil
import subprocess
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response

MAX_VIDEO_BYTES = 50 * 1024 * 1024
SYNTHESIS_LOCK = Lock()
app = FastAPI(title="AI Voice")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        origin.strip()
        for origin in os.getenv("VOICE_ALLOWED_ORIGINS", "https://uamd-otyran.github.io").split(",")
        if origin.strip()
    ],
    allow_methods=["GET", "POST"],
)


@app.middleware("http")
async def limit_upload(request: Request, call_next):
    if request.method == "POST" and request.url.path == "/api/generate":
        length = request.headers.get("content-length", "")
        if not length.isdecimal():
            return JSONResponse({"detail": "Загрузите файл с известным размером."}, status_code=411)
        if int(length) > MAX_VIDEO_BYTES + 65536:
            return JSONResponse({"detail": "Максимальный размер файла — 50 МБ."}, status_code=413)
    return await call_next(request)


@lru_cache(maxsize=1)
def load_model():
    import torch
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS

    torch.set_num_threads(int(os.getenv("VOICE_THREADS", "4")))
    model_dir = os.getenv("VOICE_MODEL_DIR")
    if model_dir:
        return ChatterboxMultilingualTTS.from_local(model_dir, device="cpu")
    return ChatterboxMultilingualTTS.from_pretrained(device="cpu")


def extract_audio(source: Path, target: Path, start: float):
    try:
        subprocess.run(
            [
                "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
                "-format_whitelist", "mov,matroska,mp3,wav,ogg,flac,aac,avi,mpeg,mpegts",
                "-ss", str(start), "-i", str(source), "-map", "0:a:0", "-t", "12",
                "-ac", "1", "-ar", "24000", "-f", "wav", str(target),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=True,
            timeout=45,
        )
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        raise HTTPException(422, "Не удалось извлечь аудио. Проверьте файл и указанный момент.") from error
    if target.stat().st_size < 3 * 24000 * 2:
        raise HTTPException(422, "После указанного момента нужно хотя бы 3 секунды звука.")


@app.get("/api/health")
def health():
    if not shutil.which("ffmpeg"):
        raise HTTPException(503, "FFmpeg недоступен.")
    return {"status": "ok", "model_loaded": load_model.cache_info().currsize > 0}


@app.post("/api/generate")
def generate(
    media: UploadFile = File(),
    text: str = Form(min_length=1, max_length=250),
    start: float = Form(0, ge=0),
    consent: bool = Form(False),
):
    if not consent:
        raise HTTPException(400, "Подтвердите разрешение на использование голоса.")
    text = " ".join(text.split())
    if not text:
        raise HTTPException(422, "Введите текст для озвучки.")
    if media.size is None or not 0 < media.size <= MAX_VIDEO_BYTES:
        raise HTTPException(413, "Выберите файл размером до 50 МБ.")
    if not SYNTHESIS_LOCK.acquire(blocking=False):
        raise HTTPException(429, "Сервис уже обрабатывает запрос. Попробуйте позже.")
    try:
        with TemporaryDirectory(prefix="ai-voice-") as tmp:
            source = Path(tmp) / "sample"
            reference = Path(tmp) / "reference.wav"
            with source.open("wb") as output:
                shutil.copyfileobj(media.file, output)
            extract_audio(source, reference, start)
            try:
                model = load_model()
            except Exception as error:
                import logging

                logging.getLogger(__name__).exception("Chatterbox model loading failed")
                raise HTTPException(503, "Модель недоступна. Проверьте состояние сервиса и доступ к Hugging Face.") from error

            import soundfile

            try:
                audio = model.generate(text, language_id="ru", audio_prompt_path=str(reference))
                wav = BytesIO()
                soundfile.write(wav, audio.squeeze(0).detach().cpu().numpy(), model.sr, format="WAV", subtype="PCM_16")
            finally:
                model.conds = None
            return Response(wav.getvalue(), media_type="audio/wav", headers={"Cache-Control": "no-store"})
    finally:
        SYNTHESIS_LOCK.release()


@app.get("/", include_in_schema=False)
def site_index():
    return FileResponse(Path(__file__).with_name("index.html"))


@app.get("/{asset}", include_in_schema=False)
def site_asset(asset: str):
    if asset not in {"config.js", "voice.js", "public-voice.js", "style.css"}:
        raise HTTPException(404)
    return FileResponse(Path(__file__).with_name(asset))
