import itertools
import re
import threading
from typing import List, Optional

from PyQt6.QtCore import QObject, pyqtSignal, pyqtSlot

# Kokoro TTS dependencies
_KOKORO_IMPORT_ERROR = ""
try:
    from kokoro import KPipeline
    import numpy as np
    import sounddevice as sd
    _KOKORO_AVAILABLE = True
except (ImportError, OSError) as e:   # OSError: PortAudio library missing
    _KOKORO_AVAILABLE = False
    _KOKORO_IMPORT_ERROR = str(e)


SAMPLE_RATE = 24000   # Kokoro output rate


def split_into_sentences(text: str) -> List[str]:
    return [s.strip() for s in re.split(r'(?<=[.!?])\s+', text) if s.strip()]


_run_ids = itertools.count(1)


class _Run:
    """
    One speak() request. Each run has its own stop/pause state, so a run that
    is still winding down can never be revived by a newer one.
    """

    def __init__(self, text: str):
        self.id = next(_run_ids)
        self.text = text
        self.stop = threading.Event()
        self._unpaused = threading.Event()
        self._unpaused.set()
        self.thread: Optional[threading.Thread] = None

    @property
    def paused(self) -> bool:
        return not self._unpaused.is_set()

    def pause(self):
        self._unpaused.clear()

    def resume(self):
        self._unpaused.set()

    def cancel(self):
        self.stop.set()
        self._unpaused.set()   # wake anything waiting on pause

    def wait_unpaused(self) -> bool:
        """Block while paused. Returns False if the run was stopped."""
        self._unpaused.wait()
        return not self.stop.is_set()


class _Player:
    """
    Plays audio buffers one after another on a single output stream that stays
    open for the whole run. Pausing outputs silence without advancing the read
    position, so resume continues from the exact sample where playback paused.
    """

    def __init__(self, run: _Run):
        self._run = run
        self._lock = threading.Lock()
        self._buf: Optional["np.ndarray"] = None
        self._pos = 0
        self._done = threading.Event()
        self._done.set()
        self._stream = sd.OutputStream(
            samplerate=SAMPLE_RATE, channels=1, dtype="float32",
            callback=self._callback,
        )

    def __enter__(self):
        self._stream.start()
        return self

    def __exit__(self, *_exc):
        try:
            if self._run.stop.is_set():
                self._stream.abort()   # drop queued audio immediately
            else:
                self._stream.stop()    # let the last buffer play out
        finally:
            self._stream.close()

    def play(self, audio: "np.ndarray"):
        with self._lock:
            self._buf = np.ascontiguousarray(audio, dtype=np.float32)
            self._pos = 0
            self._done.clear()

    def wait(self) -> bool:
        """Block until the current buffer has been played. False if stopped."""
        while not self._done.wait(0.05):
            if self._run.stop.is_set():
                return False
        return not self._run.stop.is_set()

    def _callback(self, outdata, frames, _time, _status):
        if self._run.paused or self._run.stop.is_set():
            outdata.fill(0)
            return
        with self._lock:
            buf = self._buf
            if buf is None:
                outdata.fill(0)
                return
            n = min(frames, len(buf) - self._pos)
            outdata[:n, 0] = buf[self._pos:self._pos + n]
            outdata[n:] = 0
            self._pos += n
            if self._pos >= len(buf):
                self._buf = None
                self._done.set()


class TTSEngine(QObject):

    speech_started = pyqtSignal()
    speech_finished = pyqtSignal()
    word_changed = pyqtSignal(str)  # Current phrase being spoken
    error_occurred = pyqtSignal(str)

    # Worker threads report through this; it is delivered on the GUI thread,
    # where events from runs that are no longer current are dropped.
    _run_event = pyqtSignal(int, str, str)   # run id, kind, payload

    def __init__(self, parent=None):
        super().__init__(parent)
        self._run: Optional[_Run] = None     # current run; only touched on the GUI thread
        self._run_lock = threading.Lock()    # only one run synthesises/plays at a time
        self._run_event.connect(self._dispatch)

        # Kokoro settings
        self._pipeline = None
        self._voice = "af_heart"
        self._lang_code = "a"
        self._speed = 1.0

    def enable_hf(self, enabled: bool = True, voice: Optional[str] = None, lang_code: Optional[str] = None):
        if voice:
            self._voice = voice
        if lang_code and lang_code != self._lang_code:
            self._lang_code = lang_code
            self._pipeline = None

    def _get_pipeline(self):
        """Lazy-load the Kokoro pipeline (called with _run_lock held)."""
        if self._pipeline is None:
            if not _KOKORO_AVAILABLE:
                raise RuntimeError(f"Kokoro TTS not available: {_KOKORO_IMPORT_ERROR}")
            self._pipeline = KPipeline(lang_code=self._lang_code, repo_id='hexgrad/Kokoro-82M')
        return self._pipeline

    def speak(self, text: str):
        """Start speaking the given text, replacing anything already playing."""
        self.stop()

        text = re.sub(r'\s+', ' ', text).strip()
        if not text:
            return

        run = _Run(text)
        self._run = run
        run.thread = threading.Thread(target=self._speak_thread, args=(run,), daemon=True)
        run.thread.start()

    def _post(self, run: _Run, kind: str, payload: str = ""):
        self._run_event.emit(run.id, kind, payload)

    @pyqtSlot(int, str, str)
    def _dispatch(self, run_id: int, kind: str, payload: str):
        run = self._run
        if run is None or run.id != run_id:
            return   # stale: that run was stopped or replaced
        if kind == "started":
            self.speech_started.emit()
        elif kind == "sentence":
            self.word_changed.emit(payload)
        elif kind == "error":
            self.error_occurred.emit(payload)
        elif kind == "finished":
            self._run = None
            self.speech_finished.emit()

    def _speak_thread(self, run: _Run):
        # Wait for any previous run to notice its stop flag and release the
        # model and the audio device before this one starts.
        with self._run_lock:
            if run.stop.is_set():
                return
            self._post(run, "started")
            try:
                pipeline = self._get_pipeline()
                sentences = split_into_sentences(run.text) or [run.text]
                with _Player(run) as player:
                    for sentence in sentences:
                        if not run.wait_unpaused():
                            break
                        self._post(run, "sentence", sentence)
                        for _graphemes, _phonemes, audio in pipeline(
                            sentence, voice=self._voice, speed=self._speed
                        ):
                            if run.stop.is_set():
                                break
                            if audio is None:
                                continue
                            arr = audio.cpu().numpy() if hasattr(audio, 'cpu') else np.asarray(audio)
                            player.play(np.clip(arr, -1.0, 1.0))
                            if not player.wait():
                                break
                        if run.stop.is_set():
                            break
            except Exception as e:
                self._post(run, "error", f"TTS error: {e}")
            finally:
                self._post(run, "finished")

    def stop(self):
        """Stop speaking immediately. Never blocks the GUI thread."""
        run, self._run = self._run, None
        if run is not None:
            run.cancel()

    def pause(self):
        """Pause speaking; resume() continues from the same point."""
        if self._run is not None:
            self._run.pause()

    def resume(self):
        """Resume speaking."""
        if self._run is not None:
            self._run.resume()

    def set_rate_multiplier(self, multiplier: float):
        """Set speech rate (0.5x to 2.0x). Applies from the next sentence."""
        self._speed = max(0.5, min(multiplier, 2.0))

    @property
    def is_speaking(self) -> bool:
        return self._run is not None

    @property
    def is_paused(self) -> bool:
        return self._run is not None and self._run.paused

    def cleanup(self):
        """Stop speech and give the worker a moment to close the audio stream."""
        run = self._run
        self.stop()
        if run is not None and run.thread is not None:
            run.thread.join(timeout=1.0)
