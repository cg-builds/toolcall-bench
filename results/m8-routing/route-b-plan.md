# M8 Route B: one live check of the HTTP 400 prediction (not run yet)

Prediction (`code-path.md`): with `OLLAMA_GO_TEMPLATE=false`, mistral-small3.2:24b has no `tools` capability, so a `/v1/chat/completions` request with tools gets HTTP 400 "does not support tools" before any model load.

## Two things found while planning

1. **`OLLAMA_GO_TEMPLATE` is not set today; it defaults to true.** It is not in the User or Machine environment, and the tray app only adds `OLLAMA_HOST`, `OLLAMA_ORIGINS`, `OLLAMA_MODELS`, `OLLAMA_CONTEXT_LENGTH` and `OLLAMA_NO_CLOUD` to its own environment (`app/server/server.go:244-274`). The `server config` log line prints `GoTemplate(true)`, which is the value with its default of true (`envconfig/config.go:177-190`, `:317`), so it shows `true` even when the variable is unset. The same goes for `OLLAMA_VULKAN` (`:363`). So the M6 note that "the tray app also sets OLLAMA_VULKAN and OLLAMA_GO_TEMPLATE", and M7's reason via `goTemplateEnvSet`, were wrong in detail. Mistral still goes to rendered mode, through the unset branch: `!m.PreferChatTemplate && envconfig.GoTemplate(true)` (`server/routes.go:2922`). `PreferChatTemplate` can only be true when the GGUF has a chat template (`server/images.go:869-871`), and this one has none. M7's conclusion stands; its stated reason needs this correction in the M8 writeup. `results/m7-parser/` stays untouched.
2. **A tray restart would install v0.40.8.** `app.log` shows the v0.40.8 installer already downloaded (`updates_v2\c8800df1...\OllamaSetup.exe`). At startup, the tray app upgrades automatically when an update is pending and auto-update is enabled (`app/cmd/app/app.go:399-422`). That would change the Ollama version in the middle of M8.

## Procedure (each step after your OK)

The tray app is not restarted with new settings. Instead, a hand-started server runs for this one check only, and no persistent setting is changed.

0. **Before anything: you decide about the update.** Either turn off auto-update in the tray app's Settings (your change to make), or plan to keep running a hand-started server, not the tray app, until M8 is done.
1. Record the current state: `/api/version` and `/api/show` for mistral-small3.2:24b (capabilities only, no generation) into `route-b/before-show.json`, plus the current `server config` log line.
2. **You quit the tray app** (tray icon, Quit). I check that nothing is listening on 127.0.0.1:11434.
3. I start `ollama serve` with the tray app's environment plus one change, set only for that process: `OLLAMA_CONTEXT_LENGTH=16384`, `OLLAMA_NO_CLOUD=0`, `OLLAMA_GO_TEMPLATE=false`. The User variables `OLLAMA_FLASH_ATTENTION=1` and `OLLAMA_KV_CACHE_TYPE=q8_0` are inherited. Its output goes to `route-b/serve-output.txt` (not `.log`, which `.gitignore` excludes).
4. **Gate:** the new `server config` line must equal the recorded one, except for `OLLAMA_GO_TEMPLATE:false`. If anything else differs, stop.
5. `/api/show` for mistral into `route-b/after-show.json`. Prediction: `tools` is missing from `capabilities`. Wrong if `tools` is listed.
6. One capture, the M7 b0 request: `node bench/capture.mjs --case b-find-definition-large --task find-definition --toolset large --temp 0.1 --seed 1 --system bench/prompts/strict.txt --out results/m8-routing/route-b`. Prediction: HTTP 400 with an error ending in "does not support tools", and no `llama-server` start in `serve-output.txt`. Wrong if HTTP 200, or if the model loads.
7. Stop the hand-started server. Then, per your choice in step 0: you restart the tray app (auto-update off), or I start the server by hand without `OLLAMA_GO_TEMPLATE`.
8. **Restore check:** `/api/version` is still 0.40.6, the `server config` line equals the step 1 line again, and `/api/show` lists `tools` again. All three are recorded in `route-b/restore-check.json`.

Cost: one request that should not load the model, about a minute of downtime. If Ollama logs an ERROR or a crash, it is reported, not dropped.
