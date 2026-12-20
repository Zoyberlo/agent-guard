# Економія токенів у Claude Code без втрати точності: що підтверджено вимірюваннями (станом на грудень 2026)

Так, такі способи є, і майже всі робочі зводяться до одного: менше непотрібного тексту в контексті й менше зайвих ходів. Це перевірено. Найбільше дають чотири речі: стабільний кеш промпту, очищення старих результатів інструментів, калібрування effort і скорочення файлів інструкцій. Натомість популярні «стискачі» виводу та «розумні» індекси на незалежних тестах або не економлять нічого, або ще й погіршують результат.

## TL;DR

- **Найсильніші докази (рівень A).** Маскування старих результатів інструментів удвічі здешевлює агента на SWE-bench Verified і не знижує частку розв'язаних задач. LLM-згенеровані AGENTS.md/CLAUDE.md додають понад 20% вартості й трохи знижують успішність. Стиснення коду на рівні токенів коштує 6–14 п. п. частки розв'язаних задач.
- **Вимірювання вендора (рівень B), прийоми дешеві й безпечні.** Тримайте кеш теплим: не міняйте модель, effort чи MCP-сервери посеред сесії. Калібруйте effort: medium/low у сильнішої моделі часто дешевший за high у слабшої за тієї ж якості. Tool Search (відкладене завантаження MCP-інструментів, у Claude Code увімкнене за замовчуванням) зменшує контекст інструментів на 85% і водночас підвищує точність вибору інструменту.
- **Ваш досвід «необов'язкове ігнорується» підтверджено незалежно.** Скіл ponytail сам активувався 0 разів із 10 і зекономив 10,3% лише тоді, коли його примусово впорскували хуком. Агент із LSP користувався ним 0 разів на задачах локалізації, а примус «спочатку семантика» знизив успішність зі 100% до 89%. Тому механіку варто будувати на хуках і налаштуваннях: впорскування правил через SessionStart, заборона повторного читання незмінених файлів, заборона повторного запуску «зеленого» тесту без правок, обмеження субагентів.

## 1. Короткий висновок: прийоми з найкращим співвідношенням «економія / ризик для точності»

Відсортовано за силою доказів:

1. **Очищати старі результати інструментів замість LLM-підсумовування (A).**
   - JetBrains Research, SWE-agent на SWE-bench Verified, 5 конфігурацій моделей: маскування спостережень старших за 10 ходів удвічі зменшує вартість. Для Qwen3-Coder 480B (Table 1 статті «The Complexity Trap», arXiv 2508.21433) вартість впала з $1,29 до $0,61 (−52,7%), а частка розв'язаних задач зросла з 53,4% у базової лінії до 54,8% (53,8% — це результат LLM-Summary, а не базової лінії).
   - У попередньому експерименті авторів на SWE-bench Lite-50 з GPT-4.1-mini (а не в основному прогоні на Verified) спостереження (вивід інструментів) становили близько 84% токенів типового ходу SWE-agent.
2. **Не роздувати CLAUDE.md/AGENTS.md і не генерувати їх через /init (A).**
   - ETH Zurich / LogicStar.ai (Gloaguen et al., arXiv 2602.11988; Claude Code + Sonnet 4.5, Codex + GPT-5.2/5.1 mini, Qwen Code): LLM-згенеровані файли знижують середню частку розв'язаних задач на 0,5% на SWE-bench Lite і на 2% на AGENTbench, а вартість підвищують на 20% і 23% відповідно. Людські файли додають у середньому 3,34 кроку і до 19% вартості.
   - Файли, написані розробниками, дають у середньому +4%, але не для Claude Code. Огляди структури репозиторію не допомагають.\[1\]
3. **Не стискати код і вивід на рівні токенів; вирізати цілими рядками або цілими файлами (A).**
   - UIUC, 300 задач SWE-rebench, GPT-5.6 і Claude Opus 5: за однакового бюджету токенів цілі дослівні файли розв'язують на 6,3 п. п. більше, ніж найкращий компресор, і на 9,3–12,7 п. п. більше, ніж найкращий ретрівер.\[2\]
   - Видалення 20% токенів у кожному рядку коштує −9,7 п. п.\[2\]
4. **Калібрувати effort, а не ставити максимум (A + B).**
   - На складному зрізі SWE-bench Verified (preregistered, PointFive) рівень xhigh проти low дав у 2,4–4,5 раза більшу вартість, а для Opus 5 саме low лежить на фронтирі «вартість–успіх».\[3\]
   - Anthropic: Opus 4.5 на medium дорівнює найкращому результату Sonnet 4.5 на SWE-bench Verified при на 76% меншій кількості вихідних токенів.\[4\]
5. **Зберігати кеш промпту (B).**
   - Зчитування з кешу коштує 0,1× ціни вводу; запис коштує 1,25× для TTL 5 хв і 2× для TTL 1 год.\[5\]\[6\]
   - Кеш скидають: зміна моделі чи effort (на старих моделях), підключення або відключення MCP-сервера, компакт, оновлення Claude Code.\[7\]
   - У незалежних запусках vanilla Claude Code зчитування з кешу становлять 96–98% усіх токенів.\[8\]
6. **Tool Search / відкладене завантаження інструментів (B).**
   - Anthropic («Introducing advanced tool use», листопад 2025): для 50+ MCP-інструментів визначення займали приблизно 77K токенів ще до початку роботи, а з Tool Search — приблизно 8,7K, тобто −85% і 95% вікна контексту лишається вільним.
   - Точність на MCP-евалах: Opus 4 — з 49% до 74%, Opus 4.5 — з 79,5% до 88,1%.\[9\]\[10\]
7. **Прибрати з промптів «ритуали» (A + B).**
   - Вимоги на кшталт «розглянь кілька підходів» збільшують reasoning у 2,4–7,4 раза без приросту успішності (PointFive, 4 644 прогони).\[3\]
   - Чистка «verify twice / be maximally thorough» у дослідженні Anthropic дала −9% вартості та +2 п. п. точності.\[6\]
8. **Субагентів запускати свідомо, а не за замовчуванням (B + C).** Вони звільняють основне вікно, але загальна витрата токенів зростає у 2,6–3 рази (незалежні заміри на Claude Code та Codex).\[11\]\[12\]

## 2. Зведена таблиця

| Прийом | Що робити в Claude Code | Виміряна економія | Вплив на точність | Хто міряв і на чому | Рівень | Джерело |
|---|---|---|---|---|---|---|
| Маскування старого виводу інструментів | `/clear` між задачами; на API — context editing / clear tool results; власний хук не може переписати історію, тож у CLI покладайтеся на вбудоване очищення та `/clear` | −50% вартості | 0 або +1 п. п. | JetBrains Research, SWE-agent, SWE-bench Verified, 5 моделей | A | «The Complexity Trap», NeurIPS 2025 DL4Code |
| Context editing + memory tool (API) | `clear_tool_uses` + memory tool | −84% токенів (100-ходовий веб-пошук) | +29% (лише редагування), +39% (разом з пам'яттю) | Anthropic, внутрішній евал, методика не опублікована | B | Anthropic, анонс context management, вер. 2025\[13\]\[14\]\[15\] |
| Мінімальний CLAUDE.md | Лише правила, яких агент не виведе сам («composer, не npm»); без оглядів архітектури; не використовувати `/init` як є | Знімає +20–23% вартості та +2,45–3,92 кроку | LLM-файли −0,5…−2%; людські +4% (крім Claude Code) | ETH Zurich, SWE-bench Lite (300) + AGENTbench (138) | A | Gloaguen et al., arXiv 2602.11988 |
| Не стискати код токенно | Не ставити LLMLingua-подібні проксі на файли; обрізати цілими рядками | Та сама кількість токенів, але більше розв'язаних задач | +6,3 п. п. проти найкращого компресора | UIUC, 300 задач SWE-rebench, GPT-5.6 / Opus 5 | A | «Skip the Compressor», arXiv 2610.21073\[2\] |
| Калібрування effort | `/effort medium` або `low` для рутини; effort у frontmatter субагента | xhigh проти low: ×2,4–4,5 вартості; SWE-bench Verified −24% вартості (medium + стислий вивід) | Залежить від задачі: Opus 5 high→max 74→75% при +76% вартості; на довгих нетривіальних задачах effort допомагає (35→50,6%) | PointFive (preregistered); Anthropic; SWE-Serve; Mine Odyssey | A/B | arXiv 2608.01347, 2609.26777, 2610.11328; Anthropic, вер. 2026\[3\]\[6\]\[16\]\[17\] |
| Сильніша модель на нижчому effort | Спробувати новішу модель на low замість старої на high | Fable 5.1 low = Fable 5 high за 1/3 ціни (CursorBench 3.2) | Без втрати | Anthropic | B | Anthropic, «Reducing cost…», вер. 2026\[6\] |
| Збереження кешу | Не міняти модель/effort/MCP посеред сесії; моделі міняти одразу після компакту; `CLAUDE_CODE_PROMPT_CACHE_TTL=1h` для довгих пауз на API | Зчитування 0,1× (на деяких моделях 0,05×); tau2-bench: −73% вартості | Без змін | Anthropic (документація, бенчмарки) | B | Документація Claude Code «Prompt caching»; Anthropic, вер. 2026\[6\]\[18\]\[19\] |
| Tool Search (deferred MCP) | Увімкнено за замовчуванням на підтримуваних моделях; не вимикати через `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`; прибрати непотрібні MCP-сервери | −85% токенів на визначення інструментів | Opus 4.5: 79,5→88,1% | Anthropic, MCP-евали | B | Anthropic, «Advanced tool use», лист. 2025\[18\] |
| Programmatic tool calling (API) | `allowed_callers`, код-оркестрація | −37% (43 588 → 27 297) | Схожа або трохи краща, ніж у типізованих викликів; гірша, ніж shell-only | Anthropic; незалежно — «Is Bash All You Need?» | B/A | arXiv 2609.11999 |
| Чистка промпт-антипатернів | Прибрати з CLAUDE.md і скілів «CRITICAL/ALWAYS», «verify twice», «think step by step», примусові процедури | −9% вартості | +2 п. п. | Anthropic, customer-support бенчмарк | B | Anthropic, «Reducing cost…», вер. 2026\[6\] |
| Обмежувальний шаблон задачі (scope + найменша достатня зміна + умова зупинки) | Впорскувати хуком SessionStart / UserPromptSubmit | Без штрафу; зниження reasoning для однієї моделі | Без втрат на чітких задачах; на неоднозначних — 3/5 провалів прихованих тестів проти 0/5 | PointFive, 24 задачі, preregistered | A | arXiv 2608.01347\[3\] |
| Ponytail (менше коду), впорскнутий хуком | Встановити як плагін із SessionStart-хуком; копія SKILL.md у теку скілів не працює (0/10 активацій) | −10,3% вартості (p=0,004), −15% коду, −11% часу | Не виявлено різниці (9 гірше / 6 краще / 65 однаково) | JetBrains AI, SkillsBench, 80 пар, Sonnet 5 | A | JetBrains AI blog, лип. 2026\[20\] |
| Стислий стиль (caveman) | Скіл або «be brief» в output style | −8,5% вихідних токенів (рекламують −65%) | Без змін (p=0,82) | JetBrains AI, 82 пари | A | JetBrains AI blog, лип. 2026\[21\] |
| Субагенти | Лише для широкого паралельного пошуку; Explore на дешевшій моделі й low effort | Основне вікно 13,5k → 5,9k, але загалом 272k → 668k токенів, $0,17 → $0,49 | Не вимірювали | Незалежні автори (Grafana, 24k файлів; Flask) | C | dev.to/repowise, replicas.dev, 2026\[11\] |

## 3. Що одночасно покращує точність і економить токени

- **Tool Search:** −85% контексту інструментів; точність вибору інструменту в Opus 4.5 зросла з 79,5% до 88,1% (B, Anthropic).\[10\]\[22\]
- **Очищення промптів від антипатернів:** −9% вартості, +2 п. п. точності. Суперечливі правила та ручні «scratchpad»-шаблони конфліктують із вбудованим мисленням нових моделей; в одному випадку модель записала виклик інструменту всередині міркувань і так і не виконала його (B).\[6\]
- **Маскування спостережень:** Qwen3-Coder 480B піднявся з 53,4% у базової лінії до 54,8% при вартості $1,29 → $0,61 (−52,7%) (A; Table 1 у «The Complexity Trap», arXiv 2508.21433; 53,8% — це результат LLM-Summary). Зауваження: в OpenHands те саме вікно M=10 погіршило результат; вікно треба підбирати під конкретний скафолд.
- **Context editing + memory:** за даними Anthropic («Managing context on the Claude Developer Platform», 29 вересня 2025) це два різні евали. На внутрішньому наборі agentic search пам'ять разом із context editing дала +39% до базової лінії, а саме context editing — +29%. Цифра −84% токенів стосується окремого 100-ходового евалу веб-пошуку (B; без опублікованої методики).
- **Цілі дослідні файли замість чанків/стиснення:** за рівного бюджету +6,3…+12,7 п. п. (A). Retrieval-ретрівери не показують жодного файлу, який треба редагувати, у понад чверті задач.\[2\]
- **LSP на «шумних» репозиторіях і задачах «знайти всі виклики»:** F1 +0,245 і −12% токенів на hono. Але на чистому репозиторії LSP дає +16% токенів без жодного виграшу (A, попереднє дослідження, малий набір задач).\[23\]\[24\]
- **FlowPlan (CFG/DFG + явний план і перевірка):** 0,32–0,76× токенів без статистично значущої зміни успішності на SWE-bench Pro/Verified (A). Це дослідницький прототип лише для Python і C/C++, тож для PHP напряму не застосовний. Але механізм переноситься: близько двох третин токенів vanilla-агента витрачається після першої правки на повторні читання, diff і тести.\[8\]

## 4. Популярне, але не перевірене або спростоване

- **rtk (проксі стиснення CLI-виводу).** Рекламує −60–90%. JetBrains виміряли на 86 задачах:
  - на low effort вартість зросла на 7,6% (p=0,004), на high — ±0%;\[25\]
  - якість не змінилася;
  - вбудована аналітика rtk звітувала про 96,2 млн «зекономлених» токенів, хоча рахунок зріс.
  Причини: хук бачить лише близько 20% виводу інструментів (Read і Grep його обходять); Claude Code і так обрізає гігантський вивід; основну частину вартості складають кешовані перечитування.\[25\]\[26\] **Спростовано.**
- **Caveman.** Обіцяє −65%, виміряно −8,5% вихідних токенів.\[21\] **Перебільшено.**
- **LSP / repo map / MCP-індекс як «економія токенів».** На локалізації Opus 4.8 використав LSP 0 разів, LSP коштував +6% токенів (Sonnet 4.6 — +118%), а примус «спочатку семантика» знизив успішність до 89%.\[23\] Вендорні цифри semantic-search (40–98% економії, +12,5% точності в Cursor) — це рівень B/C без незалежного відтворення.\[27\]\[28\] **Для локалізації спростовано незалежно; ваше спостереження підтверджено.**
- **Скіли, на які розраховують, що «модель сама викличе».** Ponytail самоактивувався 0 разів із 10.\[20\] **Спростовано.**
- **Мультиагентність для кодування за замовчуванням.** Anthropic Engineering («How we built our multi-agent research system», 13 червня 2025): агенти зазвичай витрачають приблизно у 4 рази більше токенів, ніж чат, а мультиагентні системи — приблизно у 15 разів більше; команди агентів у plan mode — приблизно у 7 разів. Незалежно на Claude Code: примусові 4 субагенти на Flask — $0,23 → $0,72.\[12\] В одному довгому проєкті субагенти дали 83% із $4 629 витрат, причому вони ніколи не компактяться.\[29\] **Не економія.**
- **«Думай глибше», «розглянь кілька підходів», «перевір двічі».** Reasoning зростає в 1,6–7,4 раза; прогони з надлишковою перевіркою рівня 3+ коштують у 18 разів більше без приросту успішності.\[3\] **Шкідливо.**
- **LLM-підсумовування історії замість простого маскування.** Не краще за маскування, ще й ламає кеш (виклики підсумовування становлять 2,86–7,2% вартості задачі). **Без переваги.**\[30\]\[31\]
- **Важкий spec-driven процес (Spec Kit тощо).** У дослідженні практиків spec-driven прогони типово споживають у 2–3 рази більше токенів і займають приблизно вдвічі більше часу (інтерв'ю, рівень C).\[32\] Вимірювань саме plan mode у Claude Code не знайдено. **Не перевірено.**
- **Рівень D (лише твердження):** «/compact кожні 10–15 обмінів», «.claudeignore економить X%», «CLAUDE.md до 35 рядків = −50%», «хук read-once економить 40–90% токенів на Read».\[33\]\[34\] Це звіти авторів інструментів без контрольованого порівняння; нижче вони лише як ідеї для власного A/B.

## 5. Що можна зробити механічно (хуки й налаштування для agent-guard)

Усе нижче не залежить від того, чи «послухається» модель:

1. **SessionStart / UserPromptSubmit: впорскування короткого обмежувального шаблону.** Шаблон: межі задачі, найменша достатня зміна, умова зупинки («запусти релевантні тести після останньої правки; повторно — лише після нової правки або провалу»), а також обов'язкова вимога читати репозиторій, якщо специфікація неоднозначна. Доказ: ponytail −10,3% лише з хуком;\[20\] шаблон PointFive не шкодить на чітких задачах.\[3\]
2. **PreToolUse(Read): заборона повторного читання незміненого файлу.** Ключ — sha256 + розмір, а не лише mtime: Claude Code 2.1.295 виправляв саме баг із контентом, що змінився без зсуву mtime.\[35\]\[36\] Скидайте кеш після компакту (подія PreCompact або SessionStart з source=compact), бо після компакту вміст із контексту зникає.\[37\]
   - Важливо: у v2.1.86 Claude Code додав вбудовану дедуплікацію незмінених перечитувань, а у v2.1.317 (листопад 2026) прибрав заглушку «file unchanged since your last Read» без пояснення причин.\[35\]
   - Аудит 59 сесій показав, що 34% викликів Read — це перечитування незмінених файлів (C).\[36\] Перевіряйте ефект A/B, а не лічильником хука: урок rtk.\[25\]
3. **PreToolUse(Read/Glob/Grep): заборона на `vendor/`, `node_modules/`, `storage/logs/`, `public/build/`, `*.min.js`, lock-файли.** Для великих файлів вимагати `offset/limit`.
4. **PreToolUse(Bash): блокувати ідентичний повторний запуск тесту, якщо після останнього «зеленого» запуску не було Edit/Write.** Це «безпечне правило», яке пропонують PointFive. Близько половини викликів Claude Code — тести, а надлишкова перевірка дає множник вартості до 18×.\[3\]
5. **PreToolUse(Bash) з `updatedInput`: лише вузько і лише для тестів/білдів.** Наприклад, додавати тихі прапори (`--no-progress` для PHPUnit, без анімацій для Vite). Не переписуйте загальні команди, як rtk: це додало ходів і +7,6% вартості.\[25\]
   - Пам'ятайте про обрізання: `BASH_MAX_OUTPUT_LENGTH` за замовчуванням 30 000 символів (максимум 150 000). За непрохідної команди, за повідомленнями, в контекст іде лише уривок голова + хвіст без резервного файлу, тож підсумок падіння тестів може загубитися.\[38\] Тихий репортер, що друкує лише провали, вирішує і токени, і точність.
6. **PreToolUse(Task): обмеження паралельних субагентів.** Наприклад, попередження на 3 і блокування на 6 субагентах у роботі (рівень C).\[39\] У frontmatter субагентів вказуйте `model` і `effort`: в одному тесті той самий субагент на max витратив 10 921 вихідний токен проти 586 на low.\[40\]
7. **Stop-хук: не змушувати агента до «ще однієї перевірки».** Ваш Stop-хук має перевіряти факт (тест зелений після останньої правки), а не вимагати від моделі повторної верифікації.
8. **Налаштування:**
   - не підключати MCP-сервери, які не потрібні в цьому репозиторії (кожен сервер — це опис у префіксі й ризик скинути кеш);\[7\]
   - `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` / `CLAUDE_CODE_PROMPT_CACHE_TTL=1h` на API, якщо субагенти чи паузи довші за 5 хв (запис 2× окупається від другого зчитування);\[6\]\[18\]
   - не перемикати `opusplan` і модель посеред сесії — це скидає кеш.\[7\]

## 6. Як перевірити на собі: мінімальний план A/B

1. **Набір задач.** 20–30 реальних задач з історії git (Laravel + Vue), для кожної — тест, що падає до фіксу й проходить після. Відкотити до батьківського коміту, дати агентові опис з issue або коміту, оцінювати лише тестами.
2. **Запуск.** Headless, `claude -p ... --output-format json`: звіт містить input, output, cache-read і cache-write токени. Зафіксуйте версію Claude Code, модель, effort і набір MCP-серверів однаковими в обох гілках; `--max-budget-usd` — як запобіжник.
3. **Метрики.** Головна — вартість на одну успішну задачу (cost per success). Додатково: частка розв'язаних задач, кількість ходів, «нові» вхідні токени (uncached + cache write), зчитування з кешу, кількість викликів за типом.
4. **Статистика.** Лише парні порівняння (та сама задача в обох гілках). JetBrains виявили, що ідентичні спроби однієї задачі в одній гілці різняться за вартістю в середньому (медіана) на 22%, тож k=1 на 10 задачах бреше.\[25\]
   - Драбина: пілот на 10 задачах з k=3, потім повний набір.
   - Для токенів — медіана парних різниць і тест Вілкоксона; для якості — sign test.
   - Виключайте сесії, що перетнули поріг довгого контексту: вони тарифікуються інакше.\[25\]
5. **Доказ, що втручання спрацювало.** Логуйте з хука кожне спрацювання (deny/rewrite); інакше «не зекономило» не відрізнити від «не запускалося».\[25\]
6. **Щоденний облік:**
   - `/usage`: блок Session; рядок `Prompt cache (main)` з часткою кешу та ймовірною причиною промаху (v2.1.251+ / v2.1.260+); атрибуція витрат на скіли, субагентів і MCP-сервери з рекомендаціями; клавіша `f` (v2.1.305+);\[7\]\[41\]
   - `/insights`;\[41\]
   - поле `prompt_cache` у status line;\[7\]\[41\]
   - OpenTelemetry-експорт для зовнішнього дашборда;\[7\]\[41\]
   - JSONL-логи сесій у `~/.claude/projects/` для ccusage-подібних звітів (сам ccusage я в цьому дослідженні не перевіряв).

## 7. Окремий блок для API (якщо пишете власні агенти)

- **Prompt caching.**
  - Порядок префікса: tools → system → messages.\[42\]\[43\] Зчитування коштує 0,1×, запис — 1,25× (5 хв) або 2× (1 год).\[6\]\[42\]
  - Автоматичне переміщення breakpoint; прогрів кешу запитом з `max_tokens: 0`.\[6\]
  - Системні оновлення передавайте повідомленням посеред розмови, а не правкою system.\[6\]
  - Діагностика промахів кешу — в Console / cache diagnostics API.\[6\]
- **Batch API + кеш + low effort.** Anthropic: LegalBench −67% вартості (точність змінилася менш ніж на пункт); OfficeQA Pro −72% (B).\[6\]
- **Інструменти.** `defer_loading` + Tool Search;\[6\] programmatic tool calling для багатокрокових викликів; tool use examples (точність параметрів з 72% до 90%, B).\[44\]
- **Context editing і memory tool** — як у таблиці вище.

## 8. Застереження

- **Конфлікт інтересів.** Частина доказів — від вендора (Anthropic) з внутрішніми евалами без публічної методики. PointFive — FinOps-компанія; Chroma продає векторну БД; JetBrains має власного агента (Junie). Проте JetBrains публікують методику й негативні результати, зокрема для інструментів, які їм «подобалися».\[25\]
- **Розбіжність цифр Anthropic.** Для SWE-bench Verified стаття Anthropic від 8 вересня 2026 у поточній, оновленій редакції називає −24% вартості.\[6\] Цитата первинної редакції в стороннньому GitHub-issue говорить про ~55% (кроки 29 → 17, промпт-токени 75,2M → 33,7M).\[45\] Ймовірно, різниця пов'язана з перезапуском на Opus 5.5; спирайтеся на −24%.\[6\]
- **Перенесення на ваш стек.** Більшість академічних бенчмарків — це Python (SWE-bench). Для PHP/Laravel і Vue прямих вимірювань не знайдено, тож перенесення — це екстраполяція. Саме тому потрібен ваш власний A/B (розділ 6).
- **Кеш і ліміти підписки.** Prompt caching знижує ціну, але не кількість оброблених токенів.\[8\] Як кешовані токени враховуються в лімітах підписок Pro/Max, у первинних джерелах я не знайшов.

## 9. Чого не знайшов

- Вимірювань різниці витрат токенів між Windows (Git Bash / PowerShell), WSL і Linux. Пошук не дав жодного контрольованого порівняння.
- Контрольованих вимірювань plan mode чи `opusplan` у Claude Code (є лише інтерв'ю про SDD і дані про команди агентів у plan mode: ~7×).\[46\]
- Незалежного A/B саме для хуків «read-once» / заборони перечитування (є лише авторські лічильники).
- Незалежного відтворення цифр Cursor про semantic search (+12,5%) і цифри «98,7%» для code execution with MCP — у первинному джерелі в межах цього дослідження не перевірено.
- Будь-яких вимірювань для Gemini CLI. Для Codex CLI — лише окремі заміри субагентів (у 2,6 раза більше вхідних токенів) і опис обрізання виводу (10 KiB / 256 рядків, вторинне джерело).\[12\]\[47\]
- Прямих даних про формат правок саме в Claude Code. Вбудований Edit уже працює як search/replace, а цей формат у незалежному Diff-XYZ найкращий;\[48\] дані Aider про diff і whole стосуються моделей 2023–2024 років.\[49\]\[50\]

## Sources

1. [Evaluating AGENTS.md: Are Repository-Level Context Files Helpful for Coding Agents?](https://arxiv.org/pdf/2602.11988)
2. [Skip the Compressor: Coding Agents Fix More Issues When They Pick Whole Files](https://arxiv.org/pdf/2610.21073)
3. [Prompt-Induced Waste in Coding Agents: Reasoning, Effort, Harness Design, and End-to-End Cost](https://arxiv.org/pdf/2608.01347)
4. [Introducing Claude Opus 4.5 \\ Anthropic](https://www.anthropic.com/news/claude-opus-4-5)
5. [How to Reduce Claude Code Token Costs (and Why They Add Up Fast)](https://geotoolbox.ai/blog/reduce-claude-code-token-costs)
6. [Reducing cost and improving performance with Claude Platform](https://claude.com/resources/articles/reducing-cost-and-improving-performance-with-claude-platform)
7. <https://code.claude.com/docs/en/prompt-caching>
8. [FlowPlan: Reducing the Token Cost of Coding Agents with Abstraction-Guided Planning and Verification](https://arxiv.org/pdf/2611.13241)
9. [More Tools Made AI Worse - DEV Community](https://dev.to/rawveg/more-tools-made-ai-worse-po7)
10. [anthropic-docs-local/engineering/advanced-tool-use.md at master · sullivan-street-projects/anthropic-docs-local · GitHub](https://github.com/sullivan-street-projects/anthropic-docs-local/blob/master/engineering/advanced-tool-use.md)
11. [Claude Code subagents on a 24,000-file repo: what they get, what comes back, what they cost - DEV Community](https://dev.to/repowise/claude-code-subagents-on-a-24000-file-repo-what-they-get-what-comes-back-what-they-cost-3gmj)
12. [Subagents: What They Are and What They Cost (Tested)](https://replicas.dev/resources/subagents)
13. [AI Agent Memory Explained (2026)](https://sista.ai/en/insights/ai-agent-memory-short-term-long-term-explained)
14. [Context Rot in LLM Agents: Length Tests, Compaction, and Evals](https://futureagi.com/blog/context-rot-llm-agents/)
15. [What Context Editing Actually Clears, and What It Costs](https://pub.towardsai.net/what-context-editing-actually-clears-and-what-it-costs-53f580a7e62e?gi=ebc2ade2a377)
16. [Mine Odyssey: Benchmarking Spatial Agentic Intelligence in the Wild](https://arxiv.org/pdf/2610.11328)
17. [SWE-Serve: Benchmarking Agentic Engineering For Production Inference Serving](https://arxiv.org/pdf/2609.26777)
18. [Claude Code Prompt Caching: 5-Minute vs 1-Hour Cache TTL](https://omniscio.com/guides/claude-code-prompt-cache)
19. [Optimizing for cost and intelligence - Claude Platform Docs](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence)
20. <https://blog.jetbrains.com/ai/2026/07/ponytail-skill-claude-tested/>
21. [Speaking to AI Agents like Cavemen Saves 65% of Tokens. We Test.](https://blog.jetbrains.com/ai/2026/07/speak-to-ai-agents-like-cavemen-tosave-tokens/)
22. [Introducing advanced tool use for Claude \\ Anthropic](https://www.anthropic.com/research/advanced-tool-use)
23. <https://arxiv.org/html/2608.13568v1>
24. [Grep beats LSP? Why coding agents ignore your fancier tools](https://medium.com/@agentconnect/grep-beats-lsp-why-coding-agents-ignore-your-fancier-tools-5b427359f6f8)
25. [rtk Claude Code Token Savings: A Skill Trial Benchmark](https://blog.jetbrains.com/ai/2026/07/rtk-claude-code-token-savings/)
26. [RTK (Rust Token Killer): CLI Proxy for LLM Token Reduction](https://tekai.dev/references/2026-04-08-rtk-ai-rtk)
27. [Optimizing Agentic Development: The Signal Ratio](https://www.grahambrooks.com/post/optimizing-agentic-development)
28. [Semantic Code Search vs Grep for Coding Agents 2026](https://particula.tech/blog/semantic-code-search-vs-grep-coding-agents)
29. [Token spend report: subagents are 83% of a long project's cost; compaction threshold matters less · Issue #1248 · aaronsb/agent-ways · GitHub](https://github.com/aaronsb/agent-ways/issues/1248)
30. [PREreview of "The Complexity Trap: Simple Observation Masking Is as Efficient as LLM Summarization for Agent Context Management"](https://zenodo.org/records/23176605)
31. [The Complexity Trap: Simple Observation Masking Is as Efficient as LLM Summarization for Agent Context Management — JetBrains Research](https://kairos.jetbrains.com/research/articles/the-complexity-trap)
32. [Spec-Driven Development as Prescribed and as Practiced](https://arxiv.org/html/2608.25202v5)
33. [7 Ways to Cut Your Claude Code Token Usage - DEV Community](https://dev.to/boucle2026/7-ways-to-cut-your-claude-code-token-usage-elb)
34. [Claude Code Token Optimization Guide — Cut Your Token Bill in Half (2026)](https://yurukusa.github.io/cc-safe-setup/token-optimization-guide.html)
35. [Claude Code Told the Model 'File Unchanged' to Save Tokens. 2.1.317 Removed the Stub - DEV Community](https://dev.to/gabrielanhaia/claude-code-told-the-model-file-unchanged-to-save-tokens-21317-removed-the-stub-ikm)
36. [feat(hook): read-once guard, denies a redundant full re-read of an unchanged file by ArihantK15 · Pull Request #1064 · Aletheore/Aletheore · GitHub](https://github.com/Aletheore/Aletheore/pull/1064)
37. [Boucle-framework/tools/read-once at main · Bande-a-Bonnot/Boucle-framework · GitHub](https://github.com/Bande-a-Bonnot/Boucle-framework/tree/main/tools/read-once)
38. [Truncated output in Claude Code: the test failure that never makes it back](https://wmedia.es/en/tips/claude-code-truncated-output-tests)
39. [GitHub - mijevski-aleksandar/claude-guardrails: Global Claude Code hooks that prevent retry loops, duplicate reads, context overload and token waste — one-line install · GitHub](https://github.com/mijevski-aleksandar/claude-guardrails)
40. [The Effort Leak: Why Your Subagents Cost as Much as Your Main Session — wpnews](https://wpnews.pro/news/the-effort-leak-why-your-subagents-cost-as-much-as-your-main-session)
41. <https://code.claude.com/docs/en/costs>
42. [Prompt caching - Claude Platform Docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
43. [prompt caching](https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching)
44. [claude-code-best-practice/reports/claude-advanced-tool-use.md at main · shanraisshan/claude-code-best-practice · GitHub](https://github.com/shanraisshan/claude-code-best-practice/blob/main/reports/claude-advanced-tool-use.md)
45. [Calibrate per-role effort empirically with /claude-api hillclimb instead of asserting high · Issue #67 · Flux-Point-Studios/fluxpoint-plugins · GitHub](https://github.com/Flux-Point-Studios/fluxpoint-plugins/issues/67)
46. [Claude Code Subagents vs Agent Teams vs Parallel Sessions](https://www.agentastic.dev/blog/claude-code-subagents-vs-agent-teams)
47. [Tool Output Truncation: Reproduce the Loss in Two Scripts, Then Detect It in Your Own Agent](https://behavioralstatedecay.com/blog/tool-output-truncation)
48. [Diff-XYZ: A Benchmark for Evaluating Diff Understanding](https://arxiv.org/pdf/2510.12487)
49. [GPT code editing benchmarks](https://aider.chat/docs/benchmarks.html)
50. [o1-preview is SOTA on the aider leaderboard](https://aider.chat/2024/09/12/o1.html)
