<h1 align="center">🎛️ Studio Pro MCP</h1>

<p align="center"><b>Fender Studio Pro 8 · Studio One</b><br>Задавай вопросы о миксе. Проверяй правки до применения. Управляй сессией.</p>

<p align="center">
  <a href="https://github.com/luvdoping/studio-pro-mcp/releases"><img alt="v0.5.0-rc.1" src="https://img.shields.io/badge/v0.5.0--rc.1-6840C8?style=for-the-badge"></a>
  <a href="docs/TOOLS.md"><img alt="67 команд" src="https://img.shields.io/badge/67%20%D0%BA%D0%BE%D0%BC%D0%B0%D0%BD%D0%B4-146B81?style=for-the-badge"></a>
  <a href="ROADMAP.md"><img alt="В разработке" src="https://img.shields.io/badge/%D0%92%20%D1%80%D0%B0%D0%B7%D1%80%D0%B0%D0%B1%D0%BE%D1%82%D0%BA%D0%B5-137559?style=for-the-badge"></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/MIT-34384C?style=for-the-badge"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.ru.md">Русский</a>　 /　 <a href="docs/TOOLS.md">Команды</a> · <a href="ROADMAP.md">План развития</a> · <a href="CHANGELOG.md">История версий</a></p>

Studio Pro MCP связывает ИИ-ассистента со студией через локальный сервер Model Context Protocol. Попроси его проследить путь вокала до мастера, найти двойную маршрутизацию или сравнить два WAV-экспорта. По умолчанию доступно только чтение.

> [!NOTE]
> **Проект будет обновляться.** Новые версии появятся в [Releases](https://github.com/luvdoping/studio-pro-mcp/releases). В [тестовой версии с 91 командой](https://github.com/luvdoping/studio-pro-mcp/pull/1) уже появились Audio Inspector для Windows и анализ высоты тона.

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
2. Выполните `npm run setup -- --dry-run --yes` и проверьте профиль. Для установки запустите `npm run setup`. Другой профиль можно указать через `npm run setup -- --profile "путь к профилю"`. Старый мост и сервер из этого архива несовместимы.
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
| `read` | 21 | Включён по умолчанию. Чтение с диска и из DAW, аудит маршрутов, анализ WAV. |
| `review` | 22 | Дополнительно одна правка громкости, панорамы, mute или solo. Сначала предпросмотр, после одобрения одноразовый код в той же сессии. Срок 90 секунд. |
| `full` | 67 | Прямые команды, в том числе сохранение, запись, редактирование событий, настройка плагинов и снимки микса. Многие срабатывают сразу. Для проверки используйте копию проекта. |

`live_eval` отключён. В `review` остановите транспорт и откройте ранее сохранённую песню. Если открылась другая сессия или фейдер уже изменён, потребуется повторный предпросмотр. За подтверждение человеком отвечает MCP-клиент. [Примеры вызовов](docs/RECIPES.md).

## Что важно знать

- Аудит читает маршруты. Чтобы оценить тембр и ширину, сравните WAV. При эксклюзивном ASIO захват Windows может записать тишину или звук других приложений. Отдельный Audio Inspector VST3 и сканирование ручек сторонних VST3 пока в плане.
- Мост видит до 256 полос микшера, 16 инсертов и 8 посылов на канал. При совпадении имён проверяемая правка останавливается.
- Проверены программная модель DAW, обмен с настоящим MCP-клиентом и синтетические WAV в Linux. Реальную DAW на Windows и macOS предстоит проверить.
- Клиент может передать модели названия дорожек и пути. В публичные обсуждения отправляйте только искусственные примеры. [Подробнее](SECURITY.md).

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
  <a href="https://music.yandex.ru/search?text=LUVDOPING"><img alt="Яндекс Музыка" src="https://img.shields.io/badge/%D0%AF%D0%BD%D0%B4%D0%B5%D0%BA%D1%81%20%D0%9C%D1%83%D0%B7%D1%8B%D0%BA%D0%B0-A64E08?style=for-the-badge"></a>
  <a href="https://open.spotify.com/search/LUVDOPING/artists"><img alt="Spotify" src="https://img.shields.io/badge/Spotify-117641?style=for-the-badge&amp;logo=spotify&amp;logoColor=white"></a>
</p>
