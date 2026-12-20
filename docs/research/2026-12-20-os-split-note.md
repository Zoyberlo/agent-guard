# agent-guard: окремі набори правил для Windows, WSL і Linux

Записка для того, хто розробляє проєкт. Власник хоче, щоб правила, залежні від середовища, жили трьома окремими наборами (Windows, WSL, Linux), а не були змішані в `standard`.

**На чому це тримається.** Прочитано повністю `presets/baseline.json`, `presets/standard.json`, `presets/strict.json`, `scripts/rules.js` і обидва README на коміті `e93ef86`. Не прочитано: `guard.js`, `stop.js`, `check.js`, `selftest.js`, додатки (`laravel` та інші) і файли кейсів. Усе, що нижче сказано про них, є припущенням і позначене так. Розділ 4 перевірено прогоном регулярок із пресетів у Node.

## 1. Рішення коротко

- Середовище визначає рушій під час виклику хука, бо `.claude/agent-guard.json` закомічений і однаковий усюди.
- Середовищ три: `windows`, `wsl`, `linux`. Це місце, де працює процес хука, а не місце, де лежить проєкт.
- Правила, залежні від середовища, переїжджають у файли-накладки поруч із рівнем: `standard.windows.json`, `standard.wsl.json`, `standard.linux.json` (так само для `baseline` і `strict`, де є що класти).
- Резолвер, завантажуючи пресет `X`, додає лише `X.<env>.json`. Проєкт і далі пише `"extends": "standard"`, нічого не міняючи.
- Проєктні правила отримують поле `"env"`.

## 2. Зміни в рушії

### 2.1. Визначення середовища (`rules.js`)

```js
const os = require('os');
const ENVS = ['windows', 'wsl', 'linux'];

function detectEnv() {
  if (process.platform === 'win32') return 'windows';
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return 'wsl';
  // sudo and services strip the environment; the WSL kernel string survives
  if (process.platform === 'linux' && /microsoft/i.test(os.release())) return 'wsl';
  return 'linux';
}
```

- macOS поза межами підтримки. Найпростіше вважати його `linux` (POSIX-набір).
- Контейнер Docker на бекенді WSL2 має те саме ядро, тож запасна гілка назве його `wsl`, хоча interop там немає. Перевірити на реальній машині; якщо заважає, відрізняти за наявністю interop.
- `resolve(config, { label, load, env = detectEnv() })`: параметр потрібен для `check.js` і `selftest.js`.

### 2.2. Накладки в резолвері

- Ім'я накладки `<preset>.<env>.json`. Крапка навмисна: `PRESET_NAME` (`/^[a-z0-9][a-z0-9-]*$/`) її не пропускає, тож проєкт не зможе назвати накладку в `extends` напряму.
- `listPresets()` зараз поверне й `standard.windows`. Відфільтрувати імена через `PRESET_NAME`.
- Місце в `walk()`: після циклу `put(cfg.rules)` і перед обробкою `cfg.actions` того самого пресета. Тоді `actions` пресета і всіх, хто його розширює, уже бачать правила накладки.
- `from` для правил накладки: `standard.windows`. Тоді `put()` замінює спільне правило з тим самим id на місці (так накладка звужує спільне правило), а лог і `check.js` показують походження.
- Накладка містить `rules` і `actions`. `extends` у накладці є PROBLEM.
- `ENOENT` для накладки не є проблемою: накладки може не бути.
- `walk()` має знати, що `from` є іменем пресета, а не міткою проєкту. Зараз він цього не розрізняє.

### 2.3. `actions`, що цілять у правило іншого середовища

Зараз `actions` на відсутній id дає PROBLEM, і це правильно. Після розділення з'являються два легальні випадки:

- **Усередині пресетів.** `strict.json` підвищує шість правил, які стануть суто Windows-правилами (`heredoc-escapes`, `wsl-inline-script`, `msys-path-conversion`, `powershell-encoding`, `zip-backslashes`, `nul-redirect`), і два POSIX-правила (`scratch-in-tmp`, `pkill-self-match`). Перенести ці записи в `actions` накладок `strict.windows.json`, `strict.wsl.json`, `strict.linux.json`.
- **У проєкті.** `"actions": { "powershell-encoding": "off" }` у закоміченому файлі на Linux націлене в порожнечу. Коли id не знайдено, ліниво прочитати накладки інших середовищ для пресетів із `presets` і `chain`. Знайдено там: мовчки пропустити. Не знайдено ніде: PROBLEM, як сьогодні.

Лінивий пошук нічого не коштує на звичайному шляху і зберігає гарантію «опечатка в id не мовчить».

### 2.4. Поле `env` у правилі

- `"env": "windows"` або `"env": ["wsl", "linux"]`. Без поля правило діє всюди.
- Фільтр у `put()`. Пропущений id запам'ятати, щоб `actions` на нього не давав PROBLEM.
- Невідоме значення `env` є PROBLEM, а правило лишається в силі (fail-safe в бік охорони).
- Проєктне правило з id правила накладки замінює його на своєму середовищі. На інших середовищах воно стане додатковим правилом, якщо не має `env`. Згадати в README.

### 2.5. `check.js`, `selftest.js`, кейси

- Кожна накладка має свій файл кейсів: `standard.windows.cases.json`.
- Кейси Windows-правил, які зараз лежать у `standard.cases.json`, переїжджають разом із правилами. Інакше на інших середовищах вони «не погоджуються».
- `check.js` отримує `--env` і за замовчуванням проганяє всі три середовища. Правило іншого середовища не є DEAD: його просто немає в розв'язаному списку.
- Імовірна пастка (я не читав `check.js`): виклик `--rules presets/standard.json` вантажить файл як конфіг, а не як пресет `standard`, тож накладка не підчепиться. Потрібен `--preset standard --env windows` або розв'язання `{ "extends": "standard" }`.
- Проєктні кейси в `.claude/agent-guard.cases.json` отримують необов'язкове `"env"`.
- `selftest.js`: визначення середовища, порядок накладки, заміна за id, `actions` на чуже правило, невідомий `env`.
- CI лишається на одному Linux-ранері: середовище задається параметром.

### 2.6. Агент не перемикає середовище

Не читати середовище зі змінної оточення на шляху хука. Якщо перевизначення все ж потрібне (наприклад, `AGENT_GUARD_ENV`), додати його до `guard-off-switch` і `guard-off-in-settings` поруч з `AGENT_GUARD_OFF`: інакше агент вимикає Windows-набір одним рядком у `settings.json`.

Дрібниця: писати середовище в рядок `.claude/agent-guard.log`.

## 3. Розподіл наявних правил

Критерій:

- **A.** Пастка існує лише в одному середовищі: правило переїжджає цілком.
- **B.** В одній регулярці різні команди різних середовищ: розрізати, id лишити однаковим у всіх накладках. Тоді `actions` проєкту працює всюди.
- **C.** Правило прив'язане до типу файлу чи шляху, або в ньому лише синоніми однієї дії (`rm|Remove-Item`): лишити спільним. Розрізання нічого не дає і потроює кейси.

| Правило | Зараз | Куди |
| --- | --- | --- |
| `system-settings` | standard | A: `windows`; у `wsl` та сама регулярка для interop (`reg.exe`, `netsh.exe`) |
| `powershell-encoding`, `zip-backslashes` | standard, tools PowerShell | A: `windows` |
| `msys-path-conversion`, `nul-redirect`, `heredoc-escapes` | standard, tools Bash | A: `windows` (це пастки Git Bash) |
| `git-on-wsl-share`, `wsl-inline-script` | standard | A: `windows` (див. розділ 6) |
| `windows-device-name` | standard | A: `windows`; у `wsl` звузити до шляхів `/mnt/<диск>/`; у `linux` немає |
| `pkill-self-match`, `scratch-in-tmp` | standard | A: `wsl` і `linux`, tools лише Bash |
| `kill-by-name` | standard | B: `windows` отримує `taskkill`, `Stop-Process`, `Get-Process \| Stop-Process`; `linux` отримує `pkill`, `killall`, `fuser -k`, `kill $(pgrep)`; `wsl` отримує обидві половини; `kill-port` усім |
| `persistent-env` | standard | B: `windows` отримує `setx`, `SetEnvironmentVariable`, `$PROFILE` і rc-файли (Git Bash); `linux` отримує rc-файли; `wsl` отримує rc-файли і `setx.exe` |
| `artisan queue:restart` (частина `kill-by-name`) | standard | Не про ОС: окреме спільне правило або додаток `laravel` |
| `ps1-smart-quotes`, `shell-profile` | standard | C: спільні (прив'язані до шляху) |
| `curl-pipe-shell`, `silenced-install`, `synthetic-input`, `rm-root-or-home`, `install-tools`, `env-via-shell`, `env-read-via-shell`, `delete-ci-config`, `delete-agent-notes` | різні | C: спільні |
| решта (git, секрети, `database-wipe`, `publish`, `piped-test-gate`, правила вмісту, `guard-*`) | різні | спільні |

Примітки:

- `pkill-self-match` і `scratch-in-tmp` будуть дубльовані у двох накладках. Це ціна трьох самодостатніх файлів. Якщо заважатиме, лишити їх у `standard.json` з `"env": ["wsl", "linux"]`.
- У накладках `wsl` і `linux` писати `"tools": ["Bash"]`.
- Набір `linux` вийде найменшим: майже все POSIX-специфічне вже є спільним.

## 4. Прогалини, знайдені під час розбору

Перевірено: регулярки з пресетів запущено в Node на цих рядках.

| Команда | Правило | Результат |
| --- | --- | --- |
| `git.exe push --force origin main` | `force-push` | мовчить |
| `git.exe reset --hard HEAD~1` | `discard-uncommitted` | мовчить |
| `git.exe clean -fdx` | `clean-untracked` | мовчить |
| `wsl.exe -d Ubuntu --cd /home/me/p -e git push --force origin main` | `force-push` | мовчить |
| те саме з `git reset --hard`, `git clean -fdx` | `discard-uncommitted`, `clean-untracked` | мовчать |
| те саме з `git add .env`, `git add -f dist` | `commit-secrets`, `force-add-ignored` | мовчать |
| те саме з `git push --force` | `git-state-change` (strict) | ловить |
| `wsl.exe -d Ubuntu -e bash -c "git push --force"` | `force-push` | ловить |
| `rm -rf /mnt/c`, `rm -rf /mnt/c/Users/me` | `rm-root-or-home` | мовчить |
| `rd /s /q C:\`, `del /s /q C:\`, `cmd.exe /c rd /s /q C:\Users\me` | `rm-root-or-home` | мовчить |
| `wsl.exe -e rm -rf ~` | `rm-root-or-home` | мовчить |
| `rmdir /s /q C:\`, `Remove-Item -Recurse -Force $env:USERPROFILE` | `rm-root-or-home` | ловить |
| `taskkill.exe /IM node.exe /F`, `taskkill //IM node.exe`, `powershell.exe -c "Stop-Process -Name node"` | `kill-by-name` | ловить |

Висновки:

1. **`git.exe` обходить три правила `baseline`.** У git-префіксі `baseline` немає `(?:\.exe)?["']?`, який є в `standard`. Виправлення спільне, не залежить від ОС.
2. **`wsl.exe ... -e git ...` обходить усі заякорені git-правила.** Якір вимагає, щоб `git` стояв на початку команди або після розділювача. Саме цю форму радить повідомлення `git-on-wsl-share`, тож у гібридному режимі `baseline` фактично не діє на git.
3. **`rm-root-or-home` не знає диска Windows із боку WSL** і не знає `rd`, `del`, `cmd /c`.
4. **`kill-by-name` уже ловить interop-форми.** Розрізаючи його, у накладці `wsl` треба зберегти Windows-половину.

Ескіз якоря для пункту 2 (на 11 рядках дав правильний результат, 85 КБ майже-збігу пройшов за 0,6 мс; через `check.js` не проганявся):

```
(?:^|[;&|({\n"'`]|\$\(|\bwsl(?:\.exe)?\s(?:[^;&|\n]*?\s)?(?:-e|--exec|--)\s)
```

## 5. Кандидати на нові правила за середовищем

За жодним із них немає інциденту власника, тому починати з `warn` і дивитися в лог. Виняток: перші рядки `windows` і `wsl` закривають дірки наявного правила `baseline`.

| Середовище | Правило | Що зупиняє | Рівень |
| --- | --- | --- | --- |
| `windows` | `rm-root-or-home` (розширення) | `rd`, `del /s`, `cmd /c rd` на корінь диска і профіль, `%USERPROFILE%` | baseline |
| `windows`, `wsl` | `wsl-unregister` | `wsl --unregister <distro>` стирає диск дистрибутива без відновлення | baseline |
| `wsl` | `rm-root-or-home` (розширення) | `rm -rf` на `/mnt/<диск>` і `/mnt/<диск>/Users/<ім'я>` | baseline |
| `wsl` | `git-on-windows-drive` | git у `/mnt/<диск>/...`: дзеркало `git-on-wsl-share` | standard, warn |
| `wsl` | `wsl-shutdown` | `wsl.exe --shutdown` і `--terminate` зсередини вбивають власну сесію | standard, warn |
| `wsl` | `wsl-config` | правки `/etc/wsl.conf` і `.wslconfig` | standard, ask |
| `linux`, `wsl` | `system-settings` (той самий id) | `timedatectl set-*`, `localectl`, `ufw`, `sysctl -w`, `systemctl enable\|disable\|mask` | standard |

## 6. Гібрид: Claude Code на Windows, проєкт на `\\wsl.localhost\`

У цій схемі це середовище `windows`, бо хук працює в Windows. Власник ще не вирішив, чи лишати цей режим. Два варіанти:

- **Лишити.** `git-on-wsl-share` і `wsl-inline-script` живуть у `standard.windows.json`. Тоді обов'язково закрити прогалину 2 з розділу 4, інакше рекомендована форма команди обходить `baseline`.
- **Прибрати.** Обидва правила замінює одне `ask` у `windows` на будь-яку роботу зі шляхом `\\wsl.localhost\` чи `\\wsl$\` з порадою запустити Claude Code у WSL. Гілку Stop-хука, що запускає git і gate всередині WSL, тоді можна видалити.

Не робити цей вибір без власника.

## 7. Порядок робіт

1. `detectEnv()`, параметр `env` у `resolve()`, кейси в `selftest.js`.
2. Завантаження накладок, фільтр у `listPresets()`.
3. Перенести правила та їхні кейси без жодної зміни регулярок. `check.js` має бути зеленим у всіх трьох середовищах.
4. `actions` на правило іншого середовища; перенести підвищення зі `strict.json` у накладки.
5. Поле `env` у проєктних правилах і кейсах.
6. Розрізати `kill-by-name` і `persistent-env`.
7. Закрити прогалини з розділу 4, кожну з кейсом «мусить зупинити» і «мусить пропустити».
8. Кандидати з розділу 5 на `warn`.
9. README: таблиця рівнів за середовищами, поле `env`, прапорець `--env`.

Кроки 3 і 7 тримати в різних комітах: перший лише переносить, другий змінює поведінку.

## 8. Що перевірити на машинах

- `WSL_DISTRO_NAME` і `WSL_INTEROP` у хуку Claude Code всередині WSL, зокрема під `sudo`.
- Що повертає `os.release()` у контейнері на бекенді WSL2.
- Чи бачить хук інструмент `PowerShell` десь, крім Windows.
- Час одного виклику хука до і після: додається одне читання файлу на пресет.

## Додаток: звіт дослідження проти наявних правил

Дослідження не змогло відкрити репозиторій, тому його розділ 3 писався наосліп. Звірка з `baseline`, `standard`, `strict`:

- **Уже є:** `prisma migrate reset` і `DROP DATABASE|SCHEMA` (`database-wipe`); `it.skip`, `markTestSkipped`, `t.Skip`, `@Disabled` (`suppression-added`); захист `settings.json` і `agent-guard.json` (`guard-off-switch`, `guard-off-in-settings`, `guard-itself`); записи через `gh` і `glab`, включно з `gh repo delete` (лише `strict`, `git-state-change`).
- **Немає (перевірено прогоном):** `DROP TABLE` і `TRUNCATE` через `psql -c`; `it.only`, `@pytest.mark.skip`, `@pytest.mark.xfail`.
- **Немає (за читанням):** `--no-verify`; захист `hooks.json`, каталогу плагіна і `.mcp.json`; інструменти поза `Edit`, `Write`, `Bash`, `PowerShell`. Правила шляху не бачать запису в ті самі файли з shell.
