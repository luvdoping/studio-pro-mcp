# Windows audio and plug-ins · Windows и плагины

[English quick start](../README.md) · [Русский](../README.ru.md) · [Tool schemas](TOOLS.md) · [Licenses](THIRD_PARTY.md)

## Build outside the DAW

Use Windows x64, Git, Node 24, Python 3.11 or 3.12 with pip, Visual Studio 2022 Build Tools with Desktop development with C++, Windows 10/11 SDK, CMake 3.25+ and Ninja. The build script calls the default Build Tools installation. Use a separate source checkout. These commands do not install a device or plug-in. Run them in PowerShell at the repository root.

Для Windows x64 понадобятся Git, Node 24, Python 3.11 или 3.12 с pip, Visual Studio 2022 Build Tools с компонентами C++, Windows SDK, CMake 3.25+ и Ninja. Команды запускаются из корня отдельной копии. Путь к Build Tools в скрипте рассчитан на стандартную установку. Сборка не меняет DAW.

```powershell
npm ci
npm run build:audio
$env:VST3_SDK = Join-Path $HOME 'SDKs\vst3sdk-3.8.1'
git clone --branch v3.8.1_build_84 --recurse-submodules https://github.com/steinbergmedia/vst3sdk.git $env:VST3_SDK
npm run build:inspector
npm run build:serum
.\audio\.venv\Scripts\python.exe inspector\reference.py
.\audio\.venv\Scripts\python.exe -m unittest discover -s audio -p "test_*.py" -v
npm test
```

With a complete existing SDK set `VST3_SDK` to its root and skip cloning. Use a fresh build directory after changing SDKs. The inspector build runs CTest and the Steinberg validator. `build:serum` is optional and compiles a Windows helper using .NET Framework and Windows SDK metadata. It requires a licensed Serum installation and your local factory content to load sounds.

Если SDK уже собран со всеми подмодулями, укажите корень через `VST3_SDK` и пропустите клонирование. После смены SDK нужна чистая папка сборки. Скрипт проверит VST3 через CTest и валидатор Steinberg. Для работы с банком Serum нужны собственная лицензия, установленная заводская библиотека и, для автоматической загрузки, помощник `build:serum`.

## Install and roll back

1. Close the host, back up the existing bridge, Edit Tasks extension and VST3 bundle. Use `npm run setup -- --dry-run --yes` and inspect the target. Install the matching bridge and Edit Tasks in a disposable profile. Use one client. Protocol 2 binds requests to the session and document. A previous device may still allow basic queries. Reinstall the matching pair before editing.
2. Copy the **whole** `inspector/build/x64/VST3/Release/MCP Audio Inspector.vst3` directory to the per-user folder `%LOCALAPPDATA%\Programs\Common\VST3` if supported by your host. Avoid duplicate installations. Rescan, open a disposable project and start with `live_status`. Check the song identity before each test.
3. Set `STUDIO_MCP_MODE=full` only in a trusted client. The first Inspector call can start `inspector/build/x64/McpAudioAnalyzer.exe` on demand. For a persistent heartbeat, use the commands below in separate terminals. Use the same `STUDIO_ONE_MCP_HOME` as the client. Never run two analyzers for one session.
4. To roll back, stop your own service, quit the host, remove only the newly installed bundle, restore the backed-up device, extension and bundle together and restart. Keep working projects and presets out of the checkout.

```powershell
.\inspector\build\x64\McpAudioAnalyzer.exe --resident
# Stop the resident process after testing from another terminal
.\inspector\build\x64\McpAudioAnalyzer.exe --stop
```

Закройте DAW и сохраните резервные копии моста, расширения и VST3. Сначала проверьте профиль через `npm run setup -- --dry-run --yes`. Устанавливайте согласованную пару Bridge и Edit Tasks в тестовый профиль. Скопируйте целиком каталог плагина из шага 2 в пользовательскую папку VST3, если хост её поддерживает. Не оставляйте две копии. Пересканируйте плагины. Проверьте проект и `live_status`. В режиме `full` анализатор стартует по запросу. Для постоянного heartbeat запустите `--resident`. У сервера и анализатора должна быть одна папка обмена. При откате остановите свою службу, закройте DAW и верните все компоненты из копии.

## Verify the signal path

- Insert two Inspectors on **one** audible path immediately around the processor. Give them distinct points such as `COMP_PRE` and `COMP_POST` or use the exact instance IDs from `inspector_list`. Inserting or binding changes the project. Get approval first.
- Check transport, record, automation and solo. Note the cursor. Play a short passage, then request the latest 0.5–6 seconds during playback. Stop in a cleanup step, restore the same cursor and compare solo states. Never silently clear the user's solos.
- Check `fresh`, `droppedFrames`, `discontinuities` and sample validity on both sides. Inspect the active driver separately. A configured ASIO device and a clean Inspector window cannot exclude hardware underruns.
- The VST3 passes mono/stereo through and writes to local shared memory during real-time processing. The analyzer publishes up to 16 instances over a local named pipe. A resident process also supports heartbeat and file RPC. Analysis uses temporary float PCM. Only explicit capture requests retain WAVs. Keep that folder private.
- Compare equal sample rates (44.1–96 kHz) in one host. The DSP uses sample positions when present and tests residual alignment within ±8192 frames, checking both halves and competing peaks. Ambiguity, insufficient overlap or a score below 0.75 suppresses relative GR. A missing window can result in an error. Verify routing even if confidence is high. A bus and an unrelated master cannot isolate one processor.

```json
{"pre":{"point":"COMP_PRE"},"post":{"point":"COMP_POST"},"seconds":3}
```

Поставьте две точки на одном тракте до и после проверяемого процессора. Для этого нужно разрешение на изменение проекта. Убедитесь, что сигнал проходит через обе точки. Сравните счётчики потерь, свежесть, частоту и состояние транспорта. После прогона остановите воспроизведение, восстановите курсор и проверьте solo. При неуверенном выравнивании оценка GR отсутствует. Даже успешное сравнение показывает относительное ослабление сигнала. Внутренний индикатор компрессора может отличаться.

## Control Link and Serum

Use `live_channels` and copy the returned selector. Call `live_inserts`, then `live_plugin_knobs_scan` one slot at a time with `allowEditorFallback=false` and `refresh=true`. Scans can change Control Link focus, Auto-Fill mode and page. Confirm the title, slot and current value. `live_plugin_knob` and `live_plugin_automation` require preview, human approval and the same inputs with `preview=false`, `confirm=true` and `planId`. Stop on mismatches. Automation plays audio and can replace existing automation.

For `live_plugin_preset`, search with `action="factory"`, verify the exact selected track and instance with `scan`, then preview `factory_load` using the result ID as `name`. This tool uses `plan` instead of `planId`. The Windows helper can control the visible editor, keyboard and pointer and can save diagnostic screenshots. Keep the desktop idle. A mapped backup covers exposed values only. If the editor title or macro checks are inconclusive, stop and inspect the instrument. A file in the catalog alone does not establish compatibility.

Для VST3 проверяйте селектор, слот, название и текущее значение. Сканируйте по одному плагину, начните с `allowEditorFallback=false`. Скан меняет фокус Control Link. После предпросмотра покажите правку пользователю и только после одобрения подтвердите тот же план. Загрузка Serum через `factory_load` может работать с мышью, клавиатурой и окном плагина. Снимок ручек не сохраняет весь патч. Если проверка макросов не прошла, остановитесь.
