<h1 align="center">🎛️ Studio Pro MCP</h1>

<p align="center"><b>Fender Studio Pro 8 · Studio One</b><br>Задавай вопросы о миксе. Проверяй правки до применения. Управляй сессией.</p>

<p align="center">
  <a href="https://github.com/luvdoping/studio-pro-mcp/releases/tag/v0.6.0-rc.1"><img alt="v0.6.0-rc.1" src="https://img.shields.io/badge/v0.6.0--rc.1-6840C8?style=for-the-badge"></a>
  <a href="docs/TOOLS.md"><img alt="94 команды" src="https://img.shields.io/badge/94%20%D0%BA%D0%BE%D0%BC%D0%B0%D0%BD%D0%B4%D1%8B-146B81?style=for-the-badge"></a>
  <a href="ROADMAP.md"><img alt="В разработке" src="https://img.shields.io/badge/%D0%92%20%D1%80%D0%B0%D0%B7%D1%80%D0%B0%D0%B1%D0%BE%D1%82%D0%BA%D0%B5-137559?style=for-the-badge"></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/MIT-34384C?style=for-the-badge"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.ru.md">Русский</a>　 /　 <a href="docs/TOOLS.md">Команды</a> · <a href="ROADMAP.md">План развития</a> · <a href="CHANGELOG.md">История версий</a></p>

Studio Pro MCP связывает ИИ-ассистента со студией через локальный сервер Model Context Protocol. Попроси его проследить путь вокала до мастера, найти двойную маршрутизацию или сравнить два WAV-экспорта. По умолчанию доступно только чтение.

> [!NOTE]
> **Проект будет обновляться.** Новые версии появятся в [Releases](https://github.com/luvdoping/studio-pro-mcp/releases). Версия 0.6.0-rc.1 — публичный предварительный релиз с 94 командами; проверка для работы на реальных проектах ещё не завершена. Перед установкой посмотри [результаты проверок](docs/VALIDATION.md).

## Что можно проверить

| Задача | С чего начать |
| --- | --- |
| Проверить транспорт, запись и точки измерения | `live_session_check` без названий проекта, затем `inspector_preflight` для пары PRE/POST в режиме full |
| Вернуть микс по снимку | `live_mix_snapshot` с предпросмотром и одноразовым планом. [Примеры](docs/RECIPES.md) |
| Найти дубли маршрутов и отличить одноимённые каналы | `live_routing`, `live_channels`, `live_mix_audit` |
| Где усиливается резкость? | [Проверить эффекты по очереди](docs/RECIPES.md#chain-audit) через `live_chain_audit` на копии проекта. Будет слышно воспроизведение. |
| Сравнить мастер до и после обработки | `audio_compare_windows` для двух WAV или `inspector_compare` для одного тракта в Windows |
| Оценить тональность, BPM, аккорды и отклонение от 440 Гц | `audio_detect_key`, `audio_detect_chords`, `audio_harmonic_audit` для микса и стемов |
| Найти сибилянты и расхождения даблов | `vocal_analyze` для отдельных файлов |
| Разобраться в параметрах VST3 и банке Serum 2 | `live_plugin_knobs_scan`, `live_plugin_preset` в режиме `full` |
| Сохранить версии экспорта и сравнить их | `audio_latest_mixdown` и `audio_mixdown_versions` |

[Сборка, установка и проверка Inspector и Serum](docs/WINDOWS.md) · [Ограничения и тесты](docs/VALIDATION.md)

## 🚀 Попробовать без студии

Понадобятся Node.js 22 или 24 и Git. Если скачали ZIP, распакуйте его и начните с третьей команды в папке с `package.json`.

```sh
git clone https://github.com/luvdoping/studio-pro-mcp.git
cd studio-pro-mcp
npm ci
npm run demo
```

На учебном микшере голос идёт в одну группу и выходом, и посылом. Возврат комнаты может образовать петлю, а сама комната в solo. Демо показывает эти три находки. Оно работает без аудио, установки моста и открытого проекта.

## Как подключить

1. Один раз откройте DAW для создания профиля и закройте её. **Если уже есть свой MCP Bridge, сохраните копии устройства, расширения, данных и настроек клиента.** Идентификаторы совпадают с исходной версией. Не ставьте этот форк поверх рабочей кастомной сборки.
2. Выполните `npm run setup -- --dry-run --yes` и проверьте профиль. Для установки запустите `npm run setup`. Другой профиль можно указать через `npm run setup -- --profile "путь к профилю"`. Для правок нужен согласованный комплект сервера, моста и Edit Tasks.
3. Перезапустите DAW. В разделе **Options / Preferences → External Devices → Add** выберите **studio-one-mcp → MCP Bridge**. В Studio Pro 8 начните с **None** для обоих портов. Старым версиям может понадобиться порт IAC или loopMIDI.
4. Откройте тестовую сессию и выполните `npm run doctor`. Скопируйте конфигурацию из мастера в локальный MCP-клиент с поддержкой stdio. [Пример JSON](README.md#connect-a-daw). Перезапустите клиент. Один экземпляр сервера на папку обмена.
5. Для анализа файлов установите Python 3.10+ с pip, лучше 3.12, и выполните `npm run build:audio`. На macOS для сборки модуля захвата нужны инструменты Swift. Для анализа готовых WAV достаточно установить `audio/requirements.txt` в `audio/.venv`.

## Что сказать ассистенту

> Вызови studio_guide с language="ru" и show_all=true. Покажи, что доступно в текущем режиме и что требует подключения DAW.

> Проверь live_status, затем live_mix_audit. Покажи номера каналов с повторными посылами, возможными петлями, включённым solo и записью автоматизации. Ничего не меняй.

> Сравни два экспорта по шесть секунд с позиций 12 и 24 секунды через audio_compare_windows. Покажи разницу в LU, что теряется в моно и где середина шире. Укажи, какой вариант приглушить для честного A/B.

> В режиме review прочитай live_channels и покажи, что изменится, если опустить выбранный канал на 1,5 дБ. Дождись моего согласия.

## Как управлять доступом

Меняйте `STUDIO_MCP_MODE` в настройках запуска сервера. После смены режима перезапустите клиент.

| Режим | Команд | Возможности |
| --- | ---: | --- |
| `read` | 32 | Включён по умолчанию. Чтение с диска и из DAW, аудит маршрутов, анализ WAV. |
| `review` | 33 | Дополнительно одна правка громкости, панорамы, mute или solo. Сначала предпросмотр, после одобрения одноразовый код в той же сессии. Срок 90 секунд. |
| `full` | 94 | Прямые команды, в том числе сохранение, запись, редактирование событий, настройка плагинов и снимки микса. Прямые правки могут требовать только `confirm=true` без предпросмотра. Для проверки используйте копию проекта. |

`live_eval` отключён. В `review` остановите транспорт и откройте ранее сохранённую песню. Если открылась другая сессия или фейдер уже изменён, потребуется повторный предпросмотр. За подтверждение человеком отвечает MCP-клиент. [Примеры вызовов](docs/RECIPES.md).

## Что важно знать

- Аудит читает маршруты. Чтобы оценить тембр и ширину, сравните WAV. При эксклюзивном ASIO захват Windows может записать тишину или звук других приложений. В Windows можно измерять сигнал через отдельный Inspector VST3 в режиме `full`.
- Мост видит до 256 полос микшера, 16 инсертов и 8 посылов на канал. При совпадении имён скопируйте свежий селектор с label, index и kind. Недоступные типы могут обозначаться unknown.
- Проверили чтение микшера, восстановление трёх параметров и пару PRE/POST в Studio Pro 8 на Windows с ранее установленными компонентами. Новую сборку требуется проверить в отдельном профиле. Точность тональности и BPM зависит от материала.
- Клиент может передать модели названия дорожек и пути. В публичные обсуждения отправляйте только искусственные примеры. [Подробнее](SECURITY.md).

Используйте исходники той же версии, что и инструкция. Для изменения маршрутов нужен обновлённый MCP Track Edit. На старой установке сервер откажет в смене выхода. Релиз 0.5 содержит прежние 67 команд.

## ⭐ Обновления

Задачи и критерии готовности опубликованы в [плане](ROADMAP.md). Подпишитесь на **Watch → Custom → Releases** в GitHub. Если MCP пригодился, звезда поможет другим музыкантам найти его.

Автообновления нет. Перед обновлением сделайте резервную копию. В чистой копии Git выполните `git pull --ff-only`, `npm ci` и `npm run setup -- --dry-run --yes`. Если мост изменился, после резервного копирования можно выполнить `npm run setup -- --replace-device`. Перезапустите DAW и проверьте `npm run doctor`. Снимки хранятся отдельно в папках версии 2. Старые автоматически не переносятся.

Независимый форк [b4blue/fender-studio-mcp](https://github.com/b4blue/fender-studio-mcp) и [NeanderthalMan/studio-one-mcp](https://github.com/NeanderthalMan/studio-one-mcp). Авторы исходного кода — Борис Милькович и Адам Морган. [Лицензия MIT](LICENSE).

---

<h2 align="center">🎧 LUVDOPING</h2>

<p align="center">Музыка и сведение · Автор этой версии Studio Pro MCP</p>

<p align="center">
  <a href="https://t.me/luvdoping"><img alt="Telegram" src="https://img.shields.io/badge/Telegram-167AAF?style=for-the-badge&amp;logo=telegram&amp;logoColor=white"></a>
  <a href="https://www.instagram.com/luvdoping/"><img alt="Instagram" src="https://img.shields.io/badge/Instagram-BB276A?style=for-the-badge&amp;logo=instagram&amp;logoColor=white"></a>
  <a href="https://vk.com/luvdoping"><img alt="VK" src="https://img.shields.io/badge/VK-1265D4?style=for-the-badge&amp;logo=vk&amp;logoColor=white"></a>
</p>

<p align="center">Ищи LUVDOPING на площадках<br>
  <a href="https://music.yandex.ru/artist/27017677"><img alt="Яндекс Музыка" src="https://img.shields.io/badge/%D0%AF%D0%BD%D0%B4%D0%B5%D0%BA%D1%81%20%D0%9C%D1%83%D0%B7%D1%8B%D0%BA%D0%B0-A64E08?style=for-the-badge"></a>
  <a href="https://open.spotify.com/artist/4lr2U4i333QYZgVRmtAi2h"><img alt="Spotify" src="https://img.shields.io/badge/Spotify-117641?style=for-the-badge&amp;logo=spotify&amp;logoColor=white"></a>
</p>
