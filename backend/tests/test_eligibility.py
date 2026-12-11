from __future__ import annotations

import asyncio

import pytest

from onnx_forge.eligibility import ModelTypes, TokenizerRules, architecture_check, custom_code_files, detect_tokenizer, evaluate
from onnx_forge.hf import HFError

from .conftest import MB, REPOS, FakeHF, make_repo

RULES = TokenizerRules.load()


def run(model_id: str, repos=None):
    return asyncio.run(evaluate(model_id, FakeHF(repos or REPOS), RULES))


def check(report, key):
    return next(c for c in report["checks"] if c["key"] == key)


def test_rules_file_is_consistent():
    assert RULES.families == ("BERT", "GPT2", "SENTENCEPIECE", "CLIP", "ROBERTA")
    assert set(RULES.class_to_family.values()) <= set(RULES.families)
    assert "oracle.com" in RULES.source_url


def test_bge_is_eligible():
    r = run("BAAI/bge-base-en-v1.5")
    assert r["verdict"] == "eligible"
    assert r["tokenizer"]["family"] == "BERT"
    assert r["estimates"]["dimensions"] == 768
    assert r["estimates"]["max_tokens"] == 512
    assert r["requires_opt_in"] is False
    assert r["recommended_quantization"] == "none"


def test_xlm_roberta_maps_to_sentencepiece_and_position_offset():
    r = run("intfloat/multilingual-e5-base")
    assert r["verdict"] == "eligible"
    assert r["tokenizer"]["family"] == "SENTENCEPIECE"
    assert r["estimates"]["max_tokens"] == 512  # 514 positions minus the 2 reserved ones


def test_unmapped_tokenizer_is_not_eligible_with_reason():
    r = run("Qwen/Qwen3-Embedding-0.6B")
    assert r["verdict"] == "not_eligible"
    c = check(r, "tokenizer")
    assert c["status"] == "block"
    assert "Qwen2Tokenizer" in c["detail"]
    assert "BERT, GPT2, SENTENCEPIECE, CLIP, ROBERTA" in c["detail"]


@pytest.mark.parametrize("cls", ["PreTrainedTokenizerFast", "SomethingNew", "AutoTokenizer"])
def test_unknown_or_generic_classes_never_pass(cls):
    repos = {"x/y": make_repo(tokenizer_class=cls)}
    assert run("x/y", repos)["verdict"] == "not_eligible"


def test_missing_tokenizer_class_with_unknown_model_type_is_not_eligible():
    repos = {"x/y": make_repo(tokenizer_class=None, model_type="gpt_neo")}
    r = run("x/y", repos)
    assert r["verdict"] == "not_eligible"
    assert "cannot be identified" in check(r, "tokenizer")["detail"]


def test_missing_tokenizer_class_falls_back_to_model_type_and_says_so():
    repos = {"x/y": make_repo(tokenizer_class=None, model_type="clip")}
    r = run("x/y", repos)
    assert r["tokenizer"]["family"] == "CLIP"
    assert r["tokenizer"]["inferred"] is True
    assert "inferred" in check(r, "tokenizer")["title"] + check(r, "tokenizer")["detail"]


@pytest.mark.parametrize(
    ("cls", "family"),
    [
        ("BertTokenizerFast", "BERT"),
        ("GPT2Tokenizer", "GPT2"),
        ("RobertaTokenizer", "ROBERTA"),
        ("CLIPTokenizerFast", "CLIP"),
        ("T5Tokenizer", "SENTENCEPIECE"),
    ],
)
def test_each_oracle_family_is_reachable(cls, family):
    assert detect_tokenizer({"tokenizer_class": cls}, {}, RULES)["family"] == family


def test_custom_code_needs_opt_in_but_is_not_blocked():
    r = run("nomic-ai/nomic-embed-text-v1.5")
    assert r["verdict"] == "eligible_with_warnings"
    assert r["requires_opt_in"] is True


def test_custom_code_does_not_override_a_bad_tokenizer():
    repos = {"x/y": make_repo(tokenizer_class="Qwen2Tokenizer", auto_map=True)}
    assert run("x/y", repos)["verdict"] == "not_eligible"


def test_large_model_recommends_int8():
    r = run("big/model-large")
    assert r["verdict"] == "eligible_with_warnings"
    assert r["recommended_quantization"] == "int8"


def test_missing_tokenizer_files_blocks():
    repos = {"x/y": make_repo(files=["config.json", "tokenizer_config.json", "modules.json"])}
    r = run("x/y", repos)
    assert r["verdict"] == "not_eligible"
    assert check(r, "tokenizer_files")["status"] == "block"


def test_non_embedding_model_blocks():
    repos = {"x/y": make_repo(embedding=False, files=["config.json", "tokenizer_config.json", "vocab.txt"])}
    r = run("x/y", repos)
    assert check(r, "text_embedding")["status"] == "block"


def test_license_warning_and_pass():
    assert check(run("x/y", {"x/y": make_repo(license_="apache-2.0")}), "license")["status"] == "pass"
    assert check(run("x/y", {"x/y": make_repo(license_="cc-by-nc-4.0")}), "license")["status"] == "warn"
    assert check(run("x/y", {"x/y": make_repo(license_=None)}), "license")["status"] == "warn"


def test_dry_run_check_is_pending_not_a_pass():
    assert check(run("BAAI/bge-base-en-v1.5"), "dry_run")["status"] == "pending"


def test_not_found_propagates():
    with pytest.raises(HFError) as exc:
        run("nope/nothing")
    assert exc.value.status == 404


def test_bad_revision_from_hub_is_rejected():
    repos = {"x/y": make_repo(sha="not-a-sha!")}
    with pytest.raises(HFError):
        run("x/y", repos)


def test_hostile_hub_values_do_not_crash():
    repo = make_repo()
    repo["info"]["siblings"] = [{"rfilename": 5}, "str", None, {"rfilename": "config.json", "size": "big"}]
    repo["info"]["tags"] = [1, None, {"a": 1}]
    repo["info"]["downloads"] = "lots"
    repo["files"]["config.json"] = {"hidden_size": "wide", "max_position_embeddings": -4, "model_type": ["bert"]}
    r = run("x/y", {"x/y": repo})
    assert r["verdict"] == "not_eligible"
    assert r["downloads"] == 0
    assert r["estimates"]["dimensions"] is None


def test_large_model_size_warning_carries_the_link():
    big = check(run("x/y", {"x/y": make_repo(size=418 * MB)}), "size")
    assert big["status"] == "warn" and big["link_url"].startswith("https://docs.oracle.com/")
    small = check(run("x/y", {"x/y": make_repo(size=100 * MB)}), "size")
    assert small["status"] == "pass" and "link_url" not in small


def test_size_unknown_is_not_a_failure():
    repo = make_repo()
    repo["info"]["siblings"] = [s for s in repo["info"]["siblings"] if s["rfilename"] != "model.safetensors"]
    assert check(run("x/y", {"x/y": repo}), "size")["status"] == "pass"
    assert 200 * MB  # keep MB import used


def test_mpnet_is_eligible_because_oracle_preconfigures_it():
    r = run("sentence-transformers/all-mpnet-base-v2")
    assert r["verdict"] == "eligible"
    assert r["tokenizer"]["class"] == "MPNetTokenizer"
    assert r["tokenizer"]["family"] == "BERT"


def test_distilbert_without_a_declared_class_is_found_through_model_type():
    repos = {"x/y": make_repo(tokenizer_class=None, model_type="distilbert")}
    r = run("x/y", repos)
    assert r["tokenizer"]["class"] == "DistilBertTokenizer"
    assert r["tokenizer"]["inferred"] is True
    assert r["verdict"] in {"eligible", "eligible_with_warnings"}


def test_every_extra_row_is_backed_by_written_evidence():
    import json
    from importlib import resources

    raw = json.loads(resources.files("onnx_forge").joinpath("data/supported_tokenizers.json").read_text("utf-8"))
    assert set(raw["evidence"]) <= set(raw["class_to_family"]), "evidence names a class that is not mapped"
    assert not set(raw["evidence"]) & set(raw["unmapped_notes"]), "a class cannot be both accepted and unmapped"


def test_size_warning_links_to_the_oracle_page_that_says_it():
    from onnx_forge.eligibility import SIZE_ADVICE_URL, _check

    row = _check("size", "t", "warn", "1 MB.", link_text="Oracle recommends quantization above 400 MB.", link_url=SIZE_ADVICE_URL)
    assert row["link_url"].startswith("https://docs.oracle.com/") and "400 MB" in row["link_text"]
    assert "link_url" not in _check("size", "t", "pass", "1 MB."), "no link unless one is given"


def test_size_wording_switches_to_gb_for_big_models():
    from onnx_forge.eligibility import _human_size

    assert _human_size(418 * MB) == "418 MB"
    assert _human_size(15_000_000_000) == "14.0 GB"
    assert _human_size(1024 * MB) == "1.0 GB"


class SlowHF(FakeHF):
    """A fake hub whose file fetches take time and can fail, recording how many overlap."""

    def __init__(self, repos, delays=None, errors=None):
        super().__init__(repos)
        self.delays, self.errors = delays or {}, errors or {}
        self.in_flight = self.peak = 0
        self.fetched: list[str] = []

    async def file_json(self, model_id, filename, revision):
        self.fetched.append(filename)
        self.in_flight += 1
        self.peak = max(self.peak, self.in_flight)
        try:
            await asyncio.sleep(self.delays.get(filename, 0.05))
            if filename in self.errors:
                raise self.errors[filename]
            return await super().file_json(model_id, filename, revision)
        finally:
            self.in_flight -= 1


def with_sentence_bert(repo):
    repo["info"]["siblings"].append({"rfilename": "sentence_bert_config.json", "size": 100})
    repo["files"]["sentence_bert_config.json"] = {"max_seq_length": 256}
    return repo


def test_config_files_are_fetched_at_the_same_time():
    slow = dict.fromkeys(["config.json", "tokenizer_config.json", "sentence_bert_config.json"], 0.2)
    hf = SlowHF({"x/y": with_sentence_bert(make_repo())}, delays=slow)
    report = asyncio.run(evaluate("x/y", hf, RULES))
    assert hf.peak == 3  # all three in flight together, not one after another
    assert sorted(hf.fetched) == ["config.json", "sentence_bert_config.json", "tokenizer_config.json"]
    assert report["verdict"] == run("x/y", {"x/y": with_sentence_bert(make_repo())})["verdict"]


def test_files_the_repo_lacks_are_not_requested():
    hf = SlowHF({"x/y": make_repo()})  # no sentence_bert_config.json in the listing
    asyncio.run(evaluate("x/y", hf, RULES))
    assert sorted(hf.fetched) == ["config.json", "tokenizer_config.json"]


def test_when_several_fetches_fail_the_first_file_in_order_is_reported():
    # tokenizer_config.json fails first in time, but config.json's error is the one reported,
    # exactly as when the files were fetched one by one.
    hf = SlowHF(
        {"x/y": make_repo()},
        delays={"config.json": 0.2, "tokenizer_config.json": 0.01},
        errors={
            "config.json": HFError("hf_error", "config failed"),
            "tokenizer_config.json": HFError("hf_error", "tokenizer failed"),
        },
    )
    with pytest.raises(HFError, match="config failed"):
        asyncio.run(evaluate("x/y", hf, RULES))
    assert hf.in_flight == 0  # nothing left running after the error


NOMIC_MAP = {
    "AutoConfig": "nomic-ai/nomic-bert-2048--configuration_hf_nomic_bert.NomicBertConfig",
    "AutoModel": "nomic-ai/nomic-bert-2048--modeling_hf_nomic_bert.NomicBertModel",
    "AutoModelForMaskedLM": "nomic-ai/nomic-bert-2048--modeling_hf_nomic_bert.NomicBertForPreTraining",
}


def test_code_from_another_model_is_listed_and_marked():
    """nomic-embed-text-v1.5's real auto_map: no code of its own, all of it from nomic-bert-2048."""
    files = custom_code_files("nomic-ai/nomic-embed-text-v1.5", "e" * 40, {"auto_map": NOMIC_MAP}, {})
    assert [(f["model"], f["file"], f["this_model"]) for f in files] == [
        ("nomic-ai/nomic-bert-2048", "configuration_hf_nomic_bert.py", False),
        ("nomic-ai/nomic-bert-2048", "modeling_hf_nomic_bert.py", False),
    ]
    modeling = files[1]
    assert modeling["classes"] == ["NomicBertModel", "NomicBertForPreTraining"]
    assert modeling["url"] == "https://huggingface.co/nomic-ai/nomic-bert-2048/blob/main/modeling_hf_nomic_bert.py"
    assert "network's layers" in modeling["roles"][0]
    assert "settings" in files[0]["roles"][0]


def test_code_in_the_model_itself_links_to_the_checked_revision():
    files = custom_code_files(
        "x/y", "a" * 40, {"auto_map": {"AutoModel": "modeling.M"}}, {"auto_map": {"AutoTokenizer": ["tok.T", None]}}
    )
    rev = "a" * 40
    assert [(f["file"], f["this_model"], f["revision"]) for f in files] == [("modeling.py", True, rev), ("tok.py", True, rev)]
    assert files[0]["url"] == f"https://huggingface.co/x/y/blob/{rev}/modeling.py"
    # The history shows changes made after the check too: conversion fetches the latest version.
    assert files[0]["history_url"] == "https://huggingface.co/x/y/commits/main/modeling.py"
    assert "tokens" in files[1]["roles"][0]


@pytest.mark.parametrize(
    "ref",
    ["noclass", "../evil.Cls", "bad repo--mod.Cls", "mod.sub.Cls", 42, None],
)
def test_malformed_auto_map_entries_are_skipped(ref):
    assert custom_code_files("x/y", "a" * 40, {"auto_map": {"AutoModel": ref}}) == []


def test_report_lists_the_code_and_says_where_it_runs():
    repos = {"x/y": make_repo(files=["config.json", "tokenizer_config.json", "vocab.txt", "modules.json", "helpers.py"])}
    repos["x/y"]["files"]["config.json"]["auto_map"] = {"AutoModel": "o/m--modeling.M", "AutoConfig": "configuration.C"}
    r = asyncio.run(evaluate("x/y", FakeHF(repos), RULES))
    check = next(c for c in r["checks"] if c["key"] == "custom_code")
    # The model itself is a "model"; only the separate place its code comes from is a repository.
    assert "This repository" not in check["detail"] and "Its repository" not in check["detail"]
    assert "ONNX Forge container" in check["detail"] and "never runs in your browser or in the Oracle database" in check["detail"]
    assert "fetches the code at its latest version" in check["detail"]
    assert "Some of it comes from a separate Hugging Face repository (o/m)" in check["detail"]
    assert "You don't convert that one" in check["detail"]
    listed = [(f["model"], f["file"]) for f in r["custom_code"]]
    assert listed == [("x/y", "configuration.py"), ("x/y", "helpers.py"), ("o/m", "modeling.py")]
    assert r["custom_code"][1]["classes"] == []


def test_report_without_custom_code_has_an_empty_list():
    assert run("BAAI/bge-base-en-v1.5")["custom_code"] == []


def test_report_says_all_when_every_file_is_from_a_separate_repository():
    repos = {"x/y": make_repo()}
    repos["x/y"]["files"]["config.json"]["auto_map"] = {"AutoConfig": "o/m--configuration.C", "AutoModel": "o/m--modeling.M"}
    check = next(c for c in asyncio.run(evaluate("x/y", FakeHF(repos), RULES))["checks"] if c["key"] == "custom_code")
    assert "All of it comes from a separate Hugging Face repository (o/m)" in check["detail"]


# ---------- architecture: the model type must be one the pinned transformers can build (issue #93) ----------

# The real config.json of a popular embedding model after its publisher moved it, on 2026-11-21, from custom code to a
# "native" transformers 5 config: model_type "gte", no auto_map. transformers 4.56.1 has no "gte" model.
NATIVE_GTE_CONFIG = {
    "architectures": ["GteModel"], "attention_probs_dropout_prob": 0.0, "dtype": "float32", "hidden_act": "gelu",
    "hidden_dropout_prob": 0.1, "hidden_size": 768, "initializer_range": 0.02, "intermediate_size": 3072,
    "layer_norm_eps": 1e-12, "max_position_embeddings": 8192, "model_type": "gte", "num_attention_heads": 12,
    "num_hidden_layers": 12, "pad_token_id": 0,
    "rope_parameters": {"factor": 1.0218971486541166, "rope_theta": 1000000.0, "rope_type": "linear"},
    "tie_word_embeddings": True, "transformers_version": "5.23.0", "type_vocab_size": 0, "vocab_size": 30528,
}  # fmt: skip


def test_native_config_with_an_unknown_model_type_is_not_eligible():
    repos = {"x/native": make_repo(size=547 * MB)}
    repos["x/native"]["files"]["config.json"] = NATIVE_GTE_CONFIG
    r = run("x/native", repos)
    assert r["verdict"] == "not_eligible"
    assert r["requires_opt_in"] is False
    c = check(r, "architecture")
    assert c["status"] == "block"
    assert c["title"] == "Architecture needs a newer transformers"
    assert c["detail"] == (
        "This model's architecture (gte) needs a newer transformers than the 4.56.1 that Oracle's OML4Py client uses, "
        "so the conversion would fail. The model was saved with transformers 5.23.0. "
        "Try another model, or wait for an OML4Py release with a newer transformers."
    )
    assert "repository" not in c["detail"]


def test_known_model_type_stays_eligible():
    r = run("BAAI/bge-base-en-v1.5")
    assert r["verdict"] == "eligible"
    c = check(r, "architecture")
    assert c["status"] == "pass"
    assert "bert" in c["detail"] and "4.56.1" in c["detail"]


def test_unknown_model_type_whose_own_code_supplies_the_config_needs_only_the_opt_in():
    """transformers 4.56.1 builds an unknown type from config.json's auto_map AutoConfig, so custom code can supply it."""
    repos = {"x/y": make_repo(model_type="nomic_bert")}
    repos["x/y"]["files"]["config.json"]["auto_map"] = {"AutoConfig": "configuration.C", "AutoModel": "modeling.M"}
    r = run("x/y", repos)
    assert r["verdict"] == "eligible_with_warnings"
    assert r["requires_opt_in"] is True
    assert check(r, "architecture")["status"] == "pass"
    assert "own code" in check(r, "architecture")["title"]
    assert check(r, "custom_code")["status"] == "warn"


@pytest.mark.parametrize(
    "auto_map",
    [{"AutoModel": "modeling.M"}, {"AutoModel": "o/m--modeling.M"}],
    ids=["model-class-only", "model-class-from-another-repository"],
)
def test_unknown_model_type_with_custom_code_but_no_config_class_is_not_eligible(auto_map):
    """Without AutoConfig, transformers 4.56.1 looks the type up in its own list and fails, custom code or not."""
    repos = {"x/y": make_repo(model_type="nomic_bert")}
    repos["x/y"]["files"]["config.json"]["auto_map"] = auto_map
    r = run("x/y", repos)
    assert r["verdict"] == "not_eligible"
    assert check(r, "architecture")["status"] == "block"


def test_custom_tokenizer_code_does_not_supply_the_architecture():
    repos = {"x/y": make_repo(model_type="gte")}
    repos["x/y"]["files"]["tokenizer_config.json"]["auto_map"] = {"AutoTokenizer": ["tok.T", None]}
    assert check(run("x/y", repos), "architecture")["status"] == "block"


def test_known_model_type_with_custom_code_is_unchanged():
    r = run("nomic-ai/nomic-embed-text-v1.5")  # model_type bert, custom AutoModel
    assert r["verdict"] == "eligible_with_warnings"
    assert check(r, "architecture")["status"] == "pass"


@pytest.mark.parametrize("model_type", [None, "", 7])
def test_missing_model_type_keeps_todays_behaviour(model_type):
    repos = {"x/y": make_repo()}
    repos["x/y"]["files"]["config.json"]["model_type"] = model_type
    r = run("x/y", repos)
    assert r["verdict"] == "eligible"
    assert all(c["key"] != "architecture" for c in r["checks"])


@pytest.mark.parametrize(
    ("saved_with", "hint"),
    [("5.23.0", True), ("4.57.0.dev0", True), ("4.56.1", False), ("4.40.2", False), (None, False), ("main", False), (5, False)],
)
def test_saved_with_hint_only_when_newer_than_the_pinned_version(saved_with, hint):
    c = architecture_check({"model_type": "gte", "transformers_version": saved_with}, ModelTypes.load())
    assert c is not None and c["status"] == "block"
    assert ("The model was saved with transformers" in c["detail"]) is hint
    assert c["detail"].endswith("Try another model, or wait for an OML4Py release with a newer transformers.")


def test_architecture_check_uses_the_list_it_is_given():
    old = ModelTypes(transformers_version="1.0.0", model_types=frozenset({"bert"}))
    c = architecture_check({"model_type": "roberta"}, old)
    assert c is not None and c["status"] == "block" and "than the 1.0.0" in c["detail"]
