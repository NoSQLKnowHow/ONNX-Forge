"""Model eligibility check (spec section 5).

Gate (owner decision D4): the tokenizer must be positively identified as one of the families
Oracle documents as supported. Unknown means not eligible, and there is no override.
Oracle's documentation, recorded in data/supported_tokenizers.json, has the final say.
The model's architecture must also be one the transformers pinned by Oracle's OML4Py client can build
(data/transformers_model_types.json), unless the model's own code supplies it.
"""

from __future__ import annotations

import asyncio
import functools
import json
import re
from dataclasses import dataclass
from importlib import resources
from typing import Any, Protocol

from .hf import HFError
from .names import REVISION_RE, valid_model_id

SIZE_ADVISORY_BYTES = 400 * 1024 * 1024  # Oracle recommends quantization above 400 MB


def _human_size(size: int) -> str:
    """418 MB, or 14.1 GB once it reaches a gigabyte."""
    mb = size / 1024 / 1024
    return f"{mb / 1024:.1f} GB" if mb >= 1024 else f"{mb:.0f} MB"


TEXT_EMBEDDING_PIPELINES = {"feature-extraction", "sentence-similarity"}
# Pre-approved licenses. Non-commercial (cc-by-nc*) and no-derivatives (cc-by-nd*) are deliberately NOT matched.
PERMISSIVE_LICENSE = re.compile(
    r"^(apache-2\.0|mit|bsd(-[0-9a-z.-]+)?|cc-by(-sa)?-[0-9.]+|openrail(\+\+|-[a-z]+)?|isc|unlicense)$"
)
TOKENIZER_FILE_SETS = (
    {"tokenizer.json"},
    {"vocab.txt"},
    {"vocab.json", "merges.txt"},
    {"spiece.model"},
    {"sentencepiece.bpe.model"},
)
# RoBERTa-style models reserve two position ids, so the usable sequence length is smaller.
POSITION_OFFSET_TYPES = {"roberta", "xlm-roberta"}


class HFLike(Protocol):
    async def model_info(self, model_id: str) -> dict[str, Any]: ...
    async def file_json(self, model_id: str, filename: str, revision: str) -> dict[str, Any] | None: ...
    async def whoami(self) -> dict[str, str | None]: ...


@dataclass(frozen=True)
class TokenizerRules:
    families: tuple[str, ...]
    class_to_family: dict[str, str]
    model_type_to_class: dict[str, str]
    unmapped_notes: dict[str, str]
    source_url: str
    source_quote: str
    last_verified: str

    @classmethod
    def load(cls) -> TokenizerRules:
        raw = json.loads(resources.files("onnx_forge").joinpath("data/supported_tokenizers.json").read_text("utf-8"))
        families = tuple(raw["families"])
        c2f = dict(raw["class_to_family"])
        bad = {k: v for k, v in c2f.items() if v not in families}
        if bad:
            raise ValueError(f"tokenizer classes map to unsupported families: {bad}")
        return cls(
            families=families,
            class_to_family=c2f,
            model_type_to_class=dict(raw["model_type_to_class"]),
            unmapped_notes=dict(raw.get("unmapped_notes", {})),
            source_url=raw["source"]["url"],
            source_quote=raw["source"]["quote"],
            last_verified=raw["source"]["last_verified"],
        )


@dataclass(frozen=True)
class ModelTypes:
    """The model types (config.json model_type) the transformers pinned by Oracle's OML4Py client can load.

    Generated from that transformers version by scripts/refresh-model-types.py.
    """

    transformers_version: str
    model_types: frozenset[str]

    @classmethod
    @functools.cache
    def load(cls) -> ModelTypes:
        raw = json.loads(resources.files("onnx_forge").joinpath("data/transformers_model_types.json").read_text("utf-8"))
        types = raw["model_types"]
        if not isinstance(raw["transformers_version"], str) or not types or not all(isinstance(t, str) for t in types):
            raise ValueError("data/transformers_model_types.json is malformed; regenerate it with scripts/refresh-model-types.py")
        return cls(transformers_version=raw["transformers_version"], model_types=frozenset(types))


def _version_tuple(value: Any) -> tuple[int, ...] | None:
    """(5, 23, 0) from "5.23.0" or "5.0.0.dev0"; None for anything that does not start like a version."""
    match = re.match(r"(\d+)\.(\d+)(?:\.(\d+))?", value) if isinstance(value, str) else None
    return tuple(int(part or 0) for part in match.groups()) if match else None


def architecture_check(config: dict[str, Any], known: ModelTypes) -> dict[str, str] | None:
    """Whether the converter's transformers can build this model's architecture; None if config.json names none.

    transformers looks the model_type up in its own list unless config.json's auto_map supplies a configuration
    class (AutoConfig). Only then can custom code stand in for an architecture transformers doesn't have, so only
    then does an unknown type pass here (the custom-code check still asks for the opt-in).
    """
    model_type = config.get("model_type")
    if not isinstance(model_type, str) or not model_type:
        return None
    pinned = known.transformers_version
    if model_type in known.model_types:
        return _check(
            "architecture",
            "Architecture supported",
            "pass",
            f"Model type {model_type} is built into transformers {pinned}, the version Oracle's OML4Py client uses.",
        )
    auto_map = config.get("auto_map")
    if isinstance(auto_map, dict) and auto_map.get("AutoConfig"):
        return _check(
            "architecture",
            "Architecture comes from the model's own code",
            "pass",
            f"Model type {model_type} is not built into transformers {pinned}, the version Oracle's OML4Py client uses. "
            "The model's own code supplies it (see the custom code check).",
        )
    saved_with = config.get("transformers_version")
    newer = _version_tuple(saved_with)
    hint = (
        f" The model was saved with transformers {saved_with}."
        if newer and (pinned_version := _version_tuple(pinned)) and newer > pinned_version
        else ""
    )
    return _check(
        "architecture",
        "Architecture needs a newer transformers",
        "block",
        f"This model's architecture ({model_type}) needs a newer transformers than the {pinned} that Oracle's OML4Py "
        f"client uses, so the conversion would fail.{hint} "
        "Try another model, or wait for an OML4Py release with a newer transformers.",
    )


# Oracle's page that says "For models larger than 400MB, Oracle recommends quantization." (checked 2026-12-02)
SIZE_ADVICE_URL = "https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/onnx-pipeline-models-text-embedding.html"


def _check(
    key: str, title: str, status: str, detail: str, *, link_text: str | None = None, link_url: str | None = None
) -> dict[str, str]:
    """A check row. An optional link is shown after the detail as a clickable piece of text."""
    row = {"key": key, "title": title, "status": status, "detail": detail}
    if link_text and link_url:
        row.update(link_text=link_text, link_url=link_url)
    return row


# What each kind of auto_map entry is for, in words a reviewer can use.
_CODE_ROLES = (
    ("AutoConfig", "the model's settings (its configuration class)"),
    ("AutoTokenizer", "how text is split into tokens (a tokenizer class)"),
    ("Auto", "the network's layers (the model class the converter loads and traces)"),
)


def _role(auto_key: str) -> str:
    return next(text for prefix, text in _CODE_ROLES if auto_key.startswith(prefix))


def custom_code_files(model_id: str, revision: str, *configs: dict[str, Any]) -> list[dict[str, Any]]:
    """The Python files a model's auto_map would load, each with the model it comes from.

    An entry is "module.Class" (a file in this model) or "other/model--module.Class" (a file in
    a separate repository). Neither is pinned during conversion: OML4Py downloads the model itself at its
    latest version, and transformers fetches a separate repository's code at that repository's latest version.
    A file in this model links to the revision that was checked; one in a separate repository links to main.
    """
    files: dict[tuple[str, str], dict[str, Any]] = {}
    for cfg in configs:
        auto_map = cfg.get("auto_map")
        if not isinstance(auto_map, dict):
            continue
        for key, value in auto_map.items():
            refs = value if isinstance(value, list) else [value]
            for ref in refs:
                if not isinstance(key, str) or not isinstance(ref, str) or "." not in ref:
                    continue
                repo, _, ref = ref.rpartition("--") if "--" in ref else ("", "", ref)
                module, _, cls = ref.rpartition(".")
                source = repo or model_id
                if not valid_model_id(source) or not re.fullmatch(r"[A-Za-z0-9_]+", module):
                    continue
                name = module + ".py"
                this_model = source == model_id
                row = files.setdefault(
                    (source, name),
                    {
                        "file": name,
                        "model": source,
                        "this_model": this_model,
                        "revision": revision if this_model else "main",
                        "url": f"https://huggingface.co/{source}/blob/{revision if this_model else 'main'}/{name}",
                        "history_url": f"https://huggingface.co/{source}/commits/main/{name}",
                        "classes": [],
                        "roles": [],
                    },
                )
                if cls not in row["classes"]:
                    row["classes"].append(cls)
                if _role(key) not in row["roles"]:
                    row["roles"].append(_role(key))
    return sorted(files.values(), key=lambda r: (not r["this_model"], r["model"], r["file"]))


def detect_tokenizer(
    tokenizer_config: dict[str, Any] | None, config: dict[str, Any] | None, rules: TokenizerRules
) -> dict[str, Any]:
    """Return the declared tokenizer class, its Oracle family (or None) and how we found it."""
    cls = (tokenizer_config or {}).get("tokenizer_class")
    cls = cls if isinstance(cls, str) and cls else None
    inferred = False
    if cls is None:
        model_type = (config or {}).get("model_type")
        if isinstance(model_type, str) and model_type in rules.model_type_to_class:
            cls = rules.model_type_to_class[model_type]
            inferred = True
    family = rules.class_to_family.get(cls) if cls else None
    return {"class": cls, "family": family, "inferred": inferred}


def _license_of(info: dict[str, Any]) -> str | None:
    card = info.get("cardData")
    if isinstance(card, dict) and isinstance(card.get("license"), str):
        return card["license"]
    for tag in info.get("tags") or []:
        if isinstance(tag, str) and tag.startswith("license:"):
            return tag.split(":", 1)[1]
    return None


def _weights_size(siblings: dict[str, int | None]) -> int | None:
    for pattern in (r"[^/]+\.safetensors", r"pytorch_model[^/]*\.bin"):
        sizes = [s for name, s in siblings.items() if re.fullmatch(pattern, name)]
        if sizes and all(isinstance(s, int) for s in sizes):
            return sum(sizes)  # type: ignore[arg-type]
    return None


def _int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _estimate_max_tokens(config: dict[str, Any], tok_cfg: dict[str, Any], st_cfg: dict[str, Any] | None) -> int | None:
    if st_cfg and _int(st_cfg.get("max_seq_length")):
        return _int(st_cfg["max_seq_length"])
    positions = _int(config.get("max_position_embeddings"))
    if positions and config.get("model_type") in POSITION_OFFSET_TYPES:
        positions -= 2
    declared = _int(tok_cfg.get("model_max_length"))
    candidates = [v for v in (positions, declared if declared and declared < 100_000 else None) if v]
    return min(candidates) if candidates else None


CONFIG_FILES = ("config.json", "tokenizer_config.json", "sentence_bert_config.json")


async def _fetch_configs(hf: HFLike, model_id: str, revision: str, names: set[str]) -> list[dict[str, Any] | None]:
    """Fetch the config files the repo has, all at once; None for any it lacks.

    If several fail, the first in CONFIG_FILES order is raised, as when they were fetched one by one,
    and every fetch has finished by then, so none is left running unwatched.
    """

    async def one(name: str) -> dict[str, Any] | None:
        return await hf.file_json(model_id, name, revision) if name in names else None

    results = await asyncio.gather(*(one(n) for n in CONFIG_FILES), return_exceptions=True)
    for r in results:
        if isinstance(r, BaseException):
            raise r
    return results  # type: ignore[return-value]  # no exceptions left


async def evaluate(model_id: str, hf: HFLike, rules: TokenizerRules, model_types: ModelTypes | None = None) -> dict[str, Any]:
    info = await hf.model_info(model_id)
    revision = info.get("sha")
    if not isinstance(revision, str) or not REVISION_RE.fullmatch(revision):
        raise HFError("hf_bad_response", "Hugging Face did not report a usable revision for this model.")

    siblings: dict[str, int | None] = {}
    for s in info.get("siblings") or []:
        if isinstance(s, dict) and isinstance(s.get("rfilename"), str):
            siblings[s["rfilename"]] = s.get("size") if isinstance(s.get("size"), int) else None
    names = set(siblings)

    config, tok_cfg, st_cfg = await _fetch_configs(hf, model_id, revision, names)
    config, tok_cfg = config or {}, tok_cfg or {}

    checks: list[dict[str, str]] = [_check("model", "Model found", "pass", f"Revision {revision[:10]} on Hugging Face.")]

    # 1. Tokenizer family: the gate.
    tok = detect_tokenizer(tok_cfg, config, rules)
    supported = ", ".join(rules.families)
    if tok["family"]:
        how = " (inferred from the model type)" if tok["inferred"] else ""
        checks.append(
            _check(
                "tokenizer",
                f"Tokenizer family {tok['family']}, supported",
                "pass",
                f"Declared class {tok['class']}{how}. Oracle supports: {supported}.",
            )
        )
    else:
        cls = tok["class"]
        why = rules.unmapped_notes.get(cls or "", "") if cls else ""
        if cls:
            detail = f"Declared class {cls} is not a tokenizer ONNX Forge can match to a supported family. {why}".strip()
        else:
            detail = "The repository does not declare a tokenizer class, so the family cannot be identified."
        checks.append(_check("tokenizer", "Tokenizer is not supported", "block", f"{detail} Oracle supports: {supported}."))

    # 2. Tokenizer files present.
    if any(files <= names for files in TOKENIZER_FILE_SETS):
        checks.append(_check("tokenizer_files", "Tokenizer files present", "pass", "Vocabulary files found."))
    else:
        checks.append(_check("tokenizer_files", "Tokenizer files missing", "block", "No tokenizer vocabulary files were found."))

    # 3. The converter's transformers knows the architecture (or the model's own code supplies it).
    architecture = architecture_check(config, model_types or ModelTypes.load())
    if architecture:
        checks.append(architecture)

    # 4. Custom code.
    custom = "auto_map" in config or "auto_map" in tok_cfg
    requires_opt_in = custom
    code_files = custom_code_files(model_id, revision, config, tok_cfg) if custom else []
    if custom:
        listed = {f["file"] for f in code_files if f["this_model"]}
        for name in sorted(n for n in names if n.endswith(".py") and n not in listed):
            code_files.append(
                {
                    "file": name,
                    "model": model_id,
                    "this_model": True,
                    "revision": revision,
                    "url": f"https://huggingface.co/{model_id}/blob/{revision}/{name}",
                    "history_url": f"https://huggingface.co/{model_id}/commits/main/{name}",
                    "classes": [],
                    "roles": ["other Python in this model; it runs only if one of the listed files imports it"],
                }
            )
        code_files.sort(key=lambda r: (not r["this_model"], r["model"], not r["classes"], r["file"]))
    if custom:
        others = sorted({f["model"] for f in code_files if not f["this_model"]})
        detail = (
            "This model needs Python code that isn't part of the standard Hugging Face libraries. "
            "It runs once, during conversion, inside the ONNX Forge container on the machine that runs ONNX Forge. "
            "It never runs in your browser or in the Oracle database: the ONNX file holds no Python. "
            "It is allowed only if you review it and opt in on the next screen. "
            "The conversion fetches the code at its latest version, so review it right before you convert."
        )
        if others:
            detail += (
                f" {'All' if all(not f['this_model'] for f in code_files) else 'Some'} of it comes from"
                f" a separate Hugging Face repository ({', '.join(others)}). "
                "You don't convert that one: the conversion only downloads its code."
            )
        checks.append(_check("custom_code", "Needs custom model code", "warn", detail))
    else:
        checks.append(_check("custom_code", "No custom code", "pass", "Loads with standard library code."))

    # 5. Looks like a text-embedding model.
    tags = [t for t in (info.get("tags") or []) if isinstance(t, str)]
    is_embedding = (
        "modules.json" in names
        or "sentence-transformers" in tags
        or info.get("library_name") == "sentence-transformers"
        or info.get("pipeline_tag") in TEXT_EMBEDDING_PIPELINES
    )
    if is_embedding:
        checks.append(_check("text_embedding", "Text embedding model", "pass", "Looks like a sentence-embedding model."))
    else:
        checks.append(
            _check(
                "text_embedding",
                "Does not look like a text embedding model",
                "block",
                "No sentence-transformers files, tags or feature-extraction pipeline were found.",
            )
        )

    # 6. Size.
    size = _weights_size(siblings)
    recommend = "none"
    if size is None:
        checks.append(_check("size", "Size unknown", "pass", "Weight file sizes were not reported."))
    elif size > SIZE_ADVISORY_BYTES:
        recommend = "int8"
        checks.append(
            _check(
                "size",
                "Large model: quantization recommended",
                "warn",
                f"{_human_size(size)}.",
                link_text="Oracle recommends quantization above 400 MB.",
                link_url=SIZE_ADVICE_URL,
            )
        )
    else:
        checks.append(_check("size", "Size is comfortable", "pass", f"{_human_size(size)}. No quantization needed."))

    # 7. License.
    lic = _license_of(info)
    if lic and PERMISSIVE_LICENSE.fullmatch(lic.lower()):
        checks.append(_check("license", f"Permissive license ({lic})", "pass", "Shown in the bundle README."))
    else:
        checks.append(
            _check(
                "license", "License needs review", "warn", f"License: {lic or 'not declared'}. Check it before you use the model."
            )
        )

    # 8. Dry run happens inside the conversion job (owner decision D5).
    checks.append(
        _check(
            "dry_run",
            "Converter dry run",
            "pending",
            "Runs at the start of the conversion. It can stop a conversion but never makes an unsupported tokenizer eligible.",
        )
    )

    statuses = {c["status"] for c in checks}
    verdict = "not_eligible" if "block" in statuses else ("eligible_with_warnings" if "warn" in statuses else "eligible")

    dims = next((_int(config.get(k)) for k in ("hidden_size", "d_model", "n_embd", "dim") if _int(config.get(k))), None)
    lower = tok_cfg.get("do_lower_case")
    card_license = lic
    author = model_id.split("/", 1)[0] if "/" in model_id else None
    return {
        "model_id": model_id,
        "revision": revision,
        "author": author,
        "license": card_license,
        "downloads": _int(info.get("downloads")) or 0,
        "likes": _int(info.get("likes")) or 0,
        "last_modified": info.get("lastModified") if isinstance(info.get("lastModified"), str) else None,
        "hf_url": f"https://huggingface.co/{model_id}",
        "verdict": verdict,
        "requires_opt_in": requires_opt_in,
        "custom_code": code_files,
        "tokenizer": {
            **tok,
            "supported_families": list(rules.families),
            "docs_url": rules.source_url,
            "docs_last_verified": rules.last_verified,
        },
        "estimates": {
            "dimensions": dims,
            "max_tokens": _estimate_max_tokens(config, tok_cfg, st_cfg),
            "size_bytes": size,
            "do_lower_case": lower if isinstance(lower, bool) else None,
        },
        "recommended_quantization": recommend,
        "checks": checks,
    }
