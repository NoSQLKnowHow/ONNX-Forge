# ONNX Forge

Convert Hugging Face embedding models into ONNX bundles that Oracle AI Database can load, using Oracle's OML4Py ONNX pipeline.

**Status:** specification draft. There is no application code yet.

## What it will do

1. You enter a Hugging Face embedding model id.
2. ONNX Forge checks whether the model is eligible. A model is eligible only if its tokenizer is one Oracle documents as supported (BERT, GPT2, SentencePiece, CLIP, RoBERTa).
3. You configure and run the conversion with OML4Py inside a container.
4. You download a bundle: the model artifact, a SQL load script, a README and a manifest. The artifact is a single `.onnx` file, or a `.zip` holding the graph plus external data files, depending on an External data setting on the Configure screen (the same `external_data` option as the demo repo).

The app can also import the converted model directly into Oracle Autonomous AI Database. That feature is **disabled by default**.

The container runs as a non-root user and listens on a single port.

## Documents

- [`docs/SPEC.md`](docs/SPEC.md): the current POC specification, with decisions, corrections and open items.
- [`docs/archive/`](docs/archive/): the original v1.5 specification, design governance file, HTML spec and the UI mockup. Kept for reference. The mockup is the visual target for the UI.

## Running it (planned)

The app runs in Docker or Podman, built from this repository on top of Oracle's OML4Py client image. That image needs a one-time registry login and license acceptance:

```bash
docker login container-registry.oracle.com
```

Build and run instructions will be added with the first implementation.

## Contributing

Work happens on a single branch with one pull request against `main`.
