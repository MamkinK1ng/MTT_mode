# CLAUDE.md — GTOW Toolkit

Пользовательская инструкция — в `README.md`. Здесь — устройство, форматы и всё, что выяснено
опытным путём о GTO Wizard. Общение с пользователем — по-русски.

## Состав

```
gtow_capture_ext/      Chrome MV3-расширение, работает на https://app.gtowizard.com/*
  manifest.json        early.js (document_start) + content.js (document_idle), background.js (service worker)
  early.js             до кода визарда ставит localStorage.switchers.sw_tabs_strategy = "strategy_ev"
  content.js           панель, чтение страницы, обход дерева (crawlOpens), авто по списку (autoStep)
  background.js        хранилище (chrome.storage.local), запись файлов (chrome.downloads), навигация вкладки
  priority/<format>.txt  отобранные лайнапы (по одному stacks на строку, лучшие сверху)
  priority/overrides.json  { "<stacks>": "<gametype>" } — ручная подсказка, под каким gametype открывать лайнап
  seed/index.json, seed/complete.json, seed/*.json  уже собранные деревья, грузятся в storage при старте SW
gtow_viewer/
  index.html           весь просмотрщик (vanilla JS, без сборки)
  data/preload.js      window.GTOW_PRELOAD = [деревья] — опционально, делается tools/build_preload.py
tools/
  select_lineups.py    отбор лайнапов → priority/<format>.txt
  build_preload.py     папка с деревьями → gtow_viewer/data/preload.js
  lineups/             собранные кнопкой «Собрать список» таблицы лайнапов (CSV: заголовок = позиции, строки = стеки bb)
```

Сборки, тестов и зависимостей нет. Python 3 только для tools/.

## URL визарда и ключи

`https://app.gtowizard.com/solutions?...&gametype=MTTGeneral_ICM6m1000PTFT&stacks=40.125-…&depth=40.125&history_spot=N&preflop_actions=F-R2-…&stratab=strategy_ev`

- `gametype` = `<набор решений>_<формат>`. Набор: `MTTGeneral` или `MTTSimpleTest`.
  Формат: `ICM<игроков за столом>m<размер поля>PT<фаза>`, фаза: `FT`, `BUBBLEMID`, …; PKO: `ICMPKO8m200PTBUBBLEMID`.
  Баунти в адресе нет — лайнап PKO задаётся тоже только стеками.
- `stacks` — стеки по позициям от первой (UTG/LJ/…) до BB, в bb + 0.125. `depth` = первый стек.
- `preflop_actions` — линия действий (`F`, `C`, `X`, `R2`, `R3.5`, `RAI`; **на финальном столе
  олл-ин кодируется как `R<стек>`, напр. `R13`, а не `RAI`**). `history_spot` — какой узел линии показан.
- `gmff_*` — фильтры селектора ситуаций (напр. `gmff_stacks_type=ASYMMETRIC_FAR`). Ломают
  открытие лайнапа — `lineupUrl()` их удаляет (кроме `gmff_favorite=false`).
- treeKey = `<gametype>__<stacks>`, nodeKey = первые `history_spot` действий через `-` или `root`.

## Формат дерева (один файл = один лайнап)

`Загрузки/GTOW_capture/<gametype>__<stacks>.json`:

```js
{
  gametype, stacks, depth,
  complete: true,               // обход лайнапа дошёл до конца (ставит markComplete)
  bubble: { players: [{pos, stack}], table: { <герой>: { <оппонент>: { bf, risk } } }, saved_at },
  bounties: { UTG: { usd: 175, bb: 9.94 }, ... },   // только PKO: из карточек истории в режиме «$175 (~9.94bb)»
  nodes: {
    "root" | "F" | "F-R2" | "F-R2-F" ...: {
      cells:  { "AKs": [["rgb(r, g, b)", pct], ...], ... },   // 169 рук, слои цвет действия → накопленная частота
      ev:     { "AKs": 1.23, ... },                          // EV руки в bb (вид «стратегия + EV»)
      legend: [{ action: "Raise 2" | "Allin 10" | "Fold" | "Call", pct, combos }],
      hspots: "<текст ленты истории сверху: позиции, стеки, Avg, фаза>",
      url, saved_at
    }
  }
}
```

Просмотрщик берёт фазу/Avg/стеки из `hspots` корня (регулярки в `treeInfo()`), игроков и поле — из gametype.

## Как работает сбор (content.js)

- `snapshot()` читает 169 клеток (`readCells`), EV (`readEv`), легенду (`readLegend`).
  `waitForSnap()` ждёт, пока матрица отрисуется, постоит неподвижно и **отличается от предыдущей
  отправленной** — иначе после навигации сохранилась бы матрица прошлого узла.
- Навигация по узлам — кликами по карточкам истории (`goTo`, `clickAction`), с случайными
  паузами (`humanPause`, `jitter`).
- `crawlOpens()`: для каждой позиции кроме BB — узел «все до неё сфолдили», затем для каждого
  её действия ≥ `MIN_ACTION_PCT` (2%) — узлы всех следующих позиций до BB (между ними фолды).
  Уже сохранённые узлы не перекликиваются (`treeNodes`, `openComplete`, легенда берётся из storage).
- `captureBubble()` открывает окно баббл-факторов (`.bblfctr`) и парсит его текст (`parseBubble`).
- `ensureEv()` выбирает в меню над матрицей «стратегия + EV» (не «EV»!).

### Авто по списку (`startAuto` → `autoStep`, состояние в storage, переживает перезагрузки)

1. Список: `priority/<format>.txt`, иначе собранный `lineups[gametype]`.
2. Пропуск уже готовых: `doneLineupsV2` и `lineupState` (если дерево complete — засчитывается без открытия).
3. Открытие: `openUrl(lineupUrl(stacks, gtFor(auto, stacks)))` — через background
   `chrome.tabs.update` (как ввод в адресную строку; навигация самой страницей иногда
   откатывалась на прошлый лайнап). Если через 10 с страница всё ещё не ушла — `location.assign`.
4. Проверка, что на странице именно целевой лайнап. Если нет: `altGametype` (другой набор
   решений) → `tryUiSwitch` (выбор строки в таблице селектора, только если есть собранный
   список) → `markSkipped` (в `_skipped.txt`). 3 пропуска подряд — стоп.
5. Ожидание стабильной матрицы, `ensureEv`, `crawlOpens` с `crawl.expect = stacks`
   (если во время обхода страница ушла на другой лайнап — `sendSnap` отказывается сохранять,
   обход останавливается).
6. `hasBubble` → `markComplete` → запомнить рабочий gametype в `goodPrefix[format]` → done → следующий.

Журнал — `alog()` → storage `autoLog` (последние 400 строк) → `_auto_log.txt` **только при стопе**
(периодическая перезапись вызывала окна «Сохранить как»). `_skipped.txt` пишется только при новом пропуске.
Лайнап с «Для этого спота нет решения» пропускается автоматически (`noSolution()`).

## background.js

- Каждое дерево — отдельный ключ `tree:<treeKey>` (раньше всё лежало в одном `trees`, и
  перезапись сотен МБ на каждый узел роняла вкладку; `migrate()` переносит старую схему).
- Сообщения: `node`, `bubble`, `debug`, `has`, `hasBubble`, `legend`, `treeNodes`,
  `lineupState`, `savedStacks`, `markComplete`, `importTree`, `priority`, `overrides`, `navigate`.
  Запись идёт через очередь `enqueue` (по одному), асинхронные ответы — `return true`.
- Файл дерева пишется не чаще раза в 20 с (`FILE_EVERY_MS`), сразу — при `markComplete`.
  `replaceDownload()` перед записью удаляет старую загрузку с тем же именем
  (иначе Chrome спрашивает «заменить?» / добавляет `(1)`).
- `loadSeed()` при каждом старте добавляет в storage недостающие деревья из `seed/`.

Ключи storage: `enabled`, `schema`, `nodeCount`, `tree:*`, `lineups` ({gametype: [stacks]}),
`auto` (состояние прогона), `doneLineupsV2` ({"<format>__<stacks>": true} — **без набора решений**),
`goodPrefix` ({format: gametype}), `skippedLineups`, `autoLog`, `seeded`.

## Причуды визарда (выяснено на практике — не наступать повторно)

- **Один и тот же формат лежит под разными наборами** (`MTTGeneral_` / `MTTSimpleTest_`), и
  конкретный лайнап доступен только под одним. Под неправильным визард молча показывает другой
  лайнап. Поэтому: ключи готовности без префикса (`formatOf`, `lineupKey`, `sameFormat`),
  приоритеты по формату, `goodPrefix` + `altGametype`.
- **Не писать стеки/gametype в localStorage `StudySolutions__NLHOLDEM`** — визард после этого
  откатывается на Cash 6max. Оттуда можно только удалять `gmff_*`-фильтры.
- Вид «стратегия + EV» на некоторых аккаунтах сбрасывается при перезагрузке → `early.js` и `ensureEv`.
- Сразу после навигации на экране ещё старая матрица и старая легенда → всегда сравнивать с
  предыдущей сигнатурой (`sigOf`, `lastSentSig`, `notSig`).
- Таблица стеков в селекторе виртуализирована: строки рендерятся только видимые, листать надо
  медленно (`collectLineups` — шаги по полэкрана, 500 мс).
- Открывашка флопа после закрывающего колла блокирует клики — `dismissDialogs()` (Escape).
- У визарда бывает дневной лимит просмотров на аккаунт: если «3 лайнапа подряд не открылись» —
  проверить вручную.
- Не-ICM форматы (heads-up, chipEV): баббл-факторов нет — hasIcm() отключает их чтение и требование;
  число игроков берётся из числа стеков, если в gametype нет `<N>m`.
- Heads-up: `gametype=MTTHUGeneral` (без префикса набора и без `<N>m`), в адресе нет `stacks` — только `depth`.
  `nodeInfo`/`nodeKeys` подставляют stacks = `<depth>-<depth>`, `lineupUrl` не пишет stacks. Обход HU:
  открытие SB → ответ BB → ответ SB на рейз/олл-ин BB (ключи вида `R2-R7.5`).
- Частые загрузки файлов → окна «Сохранить как»/«заменить?». Поэтому запись файлов редкая.
- Колонки таблицы стеков в селекторе названы не так, как позиции в карточках (на 7-max первая
  колонка — `UTG`, а не `UTG1`). Поэтому `rowStacks()` берёт клетки стеков по порядку, не по имени.

## Просмотрщик (gtow_viewer/index.html)

- Данные: `window.GTOW_PRELOAD` и/или кнопка «папка» (`<input webkitdirectory>`, `loadFiles`).
- `treeInfo()` — тип (Classic/PKO), поле, игроков, фазу, Avg, стеки. `POSITIONS` — места по размеру стола.
- Верхние карточки — позиции и их действия; клик идёт по линии, недостающие узлы
  достраиваются фолдами (`resolveLine`). Олл-ин: если в дереве нет `RAI`, берётся `R<стек>`.
- Библиотека («изменить»): фильтры тип / поле / фаза (`PHASE_ORDER`) / игроки 2–9 — показываются
  всегда, пустые варианты приглушены; таблица сортируется кликом по заголовку.
- Баббл-факторы — `openBubble()`.

## Как проверять изменения

- Синтаксис JS: `node --check content.js` (если есть Node) — или загрузить расширение и
  посмотреть ошибки в `chrome://extensions`.
- Расширение: ⟳ в `chrome://extensions`, F5 на визарде, прогнать 1–2 лайнапа, смотреть
  `_auto_log.txt`, консоль страницы (сообщения `GTOW capture`) и консоль service worker.
- Данные: в каждом узле 169 клеток, EV есть, легенда есть, у complete-дерева есть `bubble`.
- Просмотрщик: открыть index.html, загрузить папку, пройти по библиотеке и линиям.

## Отладочные файлы (в Загрузки/GTOW_capture)

`_auto_log.txt` журнал авто · `_skipped.txt` пропущенные лайнапы · `_nav_debug.txt` куда ушла
страница вместо целевого лайнапа · `_bubble_debug.txt` нераспознанное окно баббл-факторов ·
`_lineups_debug.txt` нераспознанная таблица стеков · `_clicks_log.txt` записанные клики ·
`_lineups_<gametype>.txt` собранный список лайнапов.

## Известное

- Часть комментариев в content.js устарела: `switchLineupUi` описан как основной способ смены
  лайнапа — теперь это последний запасной вариант (основной — переход по ссылке); про журнал
  это снова верно (раз в 20 с больше не пишется).
- `LINEUPS_PER_RUN = Infinity` — лимита на запуск нет (оставлен на случай, если понадобится).
