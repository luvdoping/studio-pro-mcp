# Roadmap · План развития

[Current changes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [На русском](README.ru.md)

We plan to ship small, testable updates. The milestones below are goals. Dates depend on host testing and access to redistributable source. Follow **Watch → Custom → Releases** on GitHub. No background updater runs in your DAW.

| Stage | What producers gain | Ready when |
| --- | --- | --- |
| RC · available in source | Routing audit, short WAV A/B, diff, guarded mixer edit | Offline regression tests and generated tool directory pass |
| 1 · host validation | A reliable install and rollback on Windows and macOS | Clean install, upgrade, restart, duplicate channel, expired preview, cursor and solo checks documented on disposable songs for each host |
| 2 · optional Audio Inspector | Measure a specific insert before and after a processor even with exclusive ASIO | Source and redistribution review completed, SDK setup documented, synthetic pass-through, drop detection, latency compensation and transport recovery tested |
| 3 · plug-in recall | Discover compatible VST3 controls and preview carefully bounded changes | Sequential discovery, per-format support matrix, duplicate names, stable IDs, stale selector rejection and read-back tested across host restarts |
| 4 · mix recall | Inspect routing and send deltas, compare matched exports, recover partial operations | Every proposed change has an itemized preview, a verified result and an explicit recovery path |
| 5 · music analysis | Tempo alternatives, likely key and tuning deviation on user-provided stems | Publish error distributions on permitted test signals. Report ambiguity, half/double tempo and abstain on low confidence |

## Приоритеты

1. Проверить установку и откат в реальных DAW, в том числе на Windows с ASIO и в проектах с кириллицей.
2. Перенести отдельный Audio Inspector после проверки исходников и лицензий. Сопоставлять захваты до и после обработки с учётом задержки. Отмечать пропуски и тишину.
3. Добавить последовательное чтение совместимых ручек VST3 с проверкой параметра перед применением. Показывать список реально поддерживаемых плагинов.
4. Расширить снимки микса и предпросмотр. Если часть операций не прошла, показывать точный список применённых изменений и способ восстановления.
5. Добавить определение темпа, тонального центра и отклонения от 440 Гц с оценкой уверенности.

Идеи и замечания принимаются в Issues. Указывайте только публичный, воспроизводимый пример. Обновления будут описаны в CHANGELOG и GitHub Releases.
