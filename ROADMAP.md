# Roadmap · План развития

[Current changes](CHANGELOG.md) · [How to contribute](CONTRIBUTING.md) · [Русский](README.ru.md)

The integration candidate includes source for the Windows Inspector, indexed mixer, Control Link tools, export history and offline analysis. Updates are manual. Follow **Watch → Custom → Releases** for announcements.

| Priority | Next milestone | Evidence required before release |
| --- | --- | --- |
| 1 | Verify the new bridge, VST3 and analyzer together | Install in a disposable profile. Check restarts, document changes, duplicate selectors, stale plans, automation and rollback. Close without saving. |
| 2 | Measure a real ASIO chain | Capture one path before and after a known gain, a bypass and a delayed processor. Record sample rate, block size, driver counters, continuity, lag and rejection of ambiguous signals. Confirm transport and solos are restored. |
| 3 | Publish a plug-in compatibility matrix | Per host and format, test sequential scan, edit, read-back and manual recovery. Check two Serum instances, assisted mode and editor focus after failure. |
| 4 | Make recall safer | Preview snapshot restores per channel, report skipped duplicates and partial operations. Test version collisions and interrupted exports. |
| 5 | Calibrate music analysis | Use redistributable labeled signals. Track error in cents, half/double BPM, relative major/minor, silent passages and modulations. Preserve low-confidence results. |
| 6 | Expand host coverage | Verify older Studio One releases, macOS MIDI and capture, Windows clean install and localized dialogs. Keep the native Inspector Windows-only until ported and tested. |

## План проверки

1. Установить новый комплект на отдельный профиль. Проверить полный цикл установки и отката.
2. Сравнить один реальный тракт до и после обработки с известной задержкой. Раздельно проверить потери драйвера и Inspector.
3. Опубликовать таблицу проверенных VST3 и сценариев Serum. Проверить восстановление фокуса и отказ при смене цели.
4. Добавить построчный предпросмотр восстановления микса и отчёт о незавершённых операциях.
5. Измерить точность BPM, строя, тональности и смен гармонии на разрешённом материале.
6. Задокументировать совместимость с предыдущими версиями Studio One и macOS.

Сроки зависят от проверок на оборудовании. В Issues присылайте искусственные примеры без данных реальных сессий.
