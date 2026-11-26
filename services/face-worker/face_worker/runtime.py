"""Imported first: nothing here may reach the internet unless downloads are asked for.

onnxruntime builds since 1.29 carry Microsoft telemetry (1DS, mobile.events.data.microsoft.com);
it is switched off by environment variable and by API before any model loads, and the container
also resolves that host to nowhere. Hugging Face runs offline once the models are cached.
"""

from __future__ import annotations

import os

os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
OFFLINE = os.environ.get("ML_OFFLINE", "1") != "0"
if OFFLINE:
    os.environ["HF_HUB_OFFLINE"] = "1"

import onnxruntime as ort  # noqa: E402

ort.disable_telemetry_events()

THREADS = max(1, int(os.environ.get("ML_THREADS", "4")))


def session_options() -> ort.SessionOptions:
    options = ort.SessionOptions()
    options.intra_op_num_threads = THREADS
    options.inter_op_num_threads = 1
    # Memory is tight in the Docker VM: no arena that keeps the peak allocation forever.
    options.enable_cpu_mem_arena = False
    return options


def session(path: str) -> ort.InferenceSession:
    return ort.InferenceSession(path, session_options(), providers=["CPUExecutionProvider"])
