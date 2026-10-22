# M8 Route A, step 3: derived model and render check (not run yet)

Goal: create `mistral-small3.2-ministral:24b`, which is `mistral-small3.2:24b` plus `PARSER ministral` and nothing else. Then show, before any generation, that both models render byte-identical prompts.

## What `ollama create` does here (Ollama `v0.40.6`)

- `FROM <name>` reads the local manifest and config (`server/model.go:27-57`). **If the name is not found locally, it pulls it** (`:29-35`). So step 1 below checks that the exact name exists first.
- Every base layer is carried over as is: weights (`:70-89`), and the template, system, license, params and the nested manifest layer (`:90-91`). So no blob is re-downloaded or re-encoded.
- The base config is copied, and only the requested `Parser` replaces it (`server/create.go:241-255`). `mistral3` is not one of the architectures that get a parser or renderer automatically (`server/create.go:869-889`), so `Renderer` stays empty.
- Because `Renderer` stays empty, the prompt is rendered from the same Go template (`server/prompt.go:135-155`). That's the claim the render check tests.

## Files

- New: `bench/modelfiles/mistral-small3.2-ministral.Modelfile`, exactly these 2 lines:
  ```
  FROM mistral-small3.2:24b
  PARSER ministral
  ```
- New: `results/m8-routing/render-check.mjs`. For each of the 5 Route A case inputs (M7 b0, b1, c1, c4 and the M6 small-set control), it sends `/api/chat` with `_debug_render_only: true` (`api/types.go:124`) to both models, then compares three things byte for byte:
  1. the base model's render
  2. the derived model's render
  3. `rawGenerateBody(...).prompt` from `bench/probe-parser.mjs`, the M7 Go-order prompt

  It reuses `buildVariant`, `rawGenerateBody`, `benchRequest` and `loadSystemPrompt`, and writes `results/m8-routing/route-a/render-check.json` with all renders and their sha256. It never overwrites a file.
- New output: `results/m8-routing/route-a/` (`create-output.txt`, `create-check.json`, `render-check.json`).

Per AGENTS.md: 2 new files plus outputs, and nothing moved or renamed. The Modelfile adds a `bench/modelfiles/` folder.

## Procedure (each after your OK)

1. **Before:** record the sha256 of the base manifest file (`~/.ollama/models/manifests/registry.ollama.ai/library/mistral-small3.2/24b`) and `/api/tags`. Check that the base name resolves locally. If it doesn't, stop, because `create` would pull.
2. **Create:** `ollama create mistral-small3.2-ministral:24b -f bench/modelfiles/mistral-small3.2-ministral.Modelfile`, with its output saved to `route-a/create-output.txt`. **Stop if the output mentions pulling or downloading.**
3. **Create check** (`route-a/create-check.json`):
   - The derived manifest's layer digests equal the base's, and only the config digest differs.
   - The derived config equals the base config plus `"parser":"ministral"`, with no `renderer`.
   - `/api/show` for the derived model lists `tools` in its capabilities (`server/images.go:470-484`).
   - The base manifest's sha256 is unchanged.
4. **Render check:** `node results/m8-routing/render-check.mjs`. Each render request first loads the model (`server/routes.go:3189` comes before `:3257`), so expect about 15 s per model the first time. Nothing is generated. **Gate:** all 5 inputs must be byte-identical across the three sources. If any differ, stop and report. Then Route A's one-variable claim fails, and steps 4 and 5 are not run.
5. Report, then ask before step 4 (the 5 Route A cases) as SPEC.md M8 says.

## Checks that could prove the setup wrong

| Claim | Wrong if |
| --- | --- |
| No download | `create` output mentions pulling, or `/api/tags` lists a new blob digest |
| Only the parser changed | any layer digest differs, or the config differs in more than `parser` |
| The base model is untouched | the base manifest's sha256 changes |
| Same prompt | any of the 5 renders differ between the models, or from the M7 Go-order prompt |

## Deviation accepted during step 3 (2026-10-22)

The create check (`route-a/create-check.json`) found the derived config differs from the base in more than `parser`: it also lacks `architecture: "amd64"`, `os: "linux"` and `rootfs` (the layer diff_ids). Those fields are not in `ConfigV2` (`types/model/config.go:6-27`), the struct Ollama decodes configs into. So `create` drops them when it reads the base config (`server/model.go:51`, `server/create.go:241-255`), and no code in `server/`, `types/` or `manifest/` reads them. CG accepted this as no runtime difference. Everything else in step 3 passed:
- the layers are identical
- the base manifest is unchanged in both `manifests-v2/` (where 0.40.6 keeps live manifests) and the older `manifests/` copy
- both models list `completion`, `vision` and `tools`

The render check in step 4 is the direct test that the prompt is unchanged.

Undo: `ollama rm mistral-small3.2-ministral:24b` removes the derived model's manifest. Whether to remove it after M8 is your call (SPEC.md M8 acceptance). Before running it, I'd check that it leaves the shared blobs in place.
