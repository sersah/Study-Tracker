# Study Tracker

An Omarchy bar plugin for tracking study sessions, subjects, consistency goals, and session depth, without leaving your desktop.

![Preview](preview.png)

## Features

### Focus Timer
- **Pomodoro** with presets: *Standard*, *Deep Work*, *Ultradian*, plus custom intervals
- **Stopwatch** for open-ended sessions
- Distinct end-of-phase chimes for focus blocks vs breaks, optional sticky notifications, and a bar overtime indicator when a phase finishes
- Sessions of one minute or longer are saved automatically

### Subjects
- Instant search
- Create subjects
- Archive subjects you no longer study

### Activity Heatmap
- Full-year scrollable calendar grid
- Jump to any month
- Hover for per-day details
- Streak counter

### Statistics
- **Daily goal tracker** in hours or blocks, with optional weekend rest days
- **Subject breakdown** as a donut chart
- **Session depth** breakdown: *Deep*, *Focused*, *Shallow*

### Notion Sync
- Automatically logs ended sessions (default ≥ 10 min) to a Notion database with **Tag**, **Duration**, **Description**, **Confidence**, **Depth**, **Date** (start–end), and **Sync ID** (`Rich text`, used for idempotent create reconciliation so retries never duplicate rows)
- 1-click **Setup Database** creates the database (from a page link) or adds missing columns without modifying your own custom columns; syncing only starts after you explicitly switch **Notion Sync: ON**
- Built-in **Session Logs** queue in the Notion tab lets you add descriptions and confidence ratings (`Needs Review` / `Getting There` / `Confident`): notes entered before a session syncs are included in the initial `POST /pages` request, while annotations saved after a session has synced stay strictly local (the plugin never calls `PATCH /pages/{id}`)
- Persists an offline write-ahead retry queue (`notion-queue.json`) and syncs automatically once back online

## Installation

```bash
omarchy plugin add https://github.com/sersah/Study-Tracker.git --enable
```

Update or remove:

```bash
omarchy plugin update io.github.sersah.study-tracker
omarchy plugin remove io.github.sersah.study-tracker
```

### Notion Setup
1. Create an Internal Integration at [notion.so/my-integrations](https://www.notion.so/my-integrations) and copy the secret token.
2. Open any Notion page (or an existing database), click `···` → **Connections** → add your integration, and copy its link.
3. Open the Notion tab (right of **Statistics**), paste the token and link, then click **Setup Database** (creates an inline *Study Tracker* database if you pasted a page link, or adds any missing columns—including the `Sync ID` `Rich text` column—to an existing database).
4. Toggle **Notion Sync: ON** to explicitly enable automatic session logging.
5. Drag columns into any order you prefer in Notion — you can freely reorder, rename, or add custom columns without breaking sync (keep the `Sync ID` column intact for duplicate-safe retries).

![Preview](notion_sync_database.png)

## Usage

### Bar widget

| Action | Result |
| --- | --- |
| Left click | Toggle the panel |
| Right click | Start / pause the timer with selected subject |

### Panel shortcuts

| Key | Action |
| --- | --- |
| `Space` / `Enter` | Start / pause |
| `r` / `s` | Reset |
| `m` | Switch mode (Pomodoro / Stopwatch) |
| `t` | Open subjects |
| `←` / `→` | Switch tabs |
| `1` / `2` / `3` | Jump to Focus / Statistics / Notion |
| `Esc` | Close the panel |

## Data

All state is stored under `~/.local/share/study-tracker/` (`chmod 700`), with sibling `.lock` files used for serialized atomic writes:

```
~/.local/share/study-tracker/data.json          # Session history, subjects, timer & goal settings
~/.local/share/study-tracker/notion.json        # Notion token, target database & schema cache (chmod 600)
~/.local/share/study-tracker/notion-queue.json  # Offline Notion write-ahead sync queue & local notes (chmod 600)
```

## Project structure

```
BarWidget.qml           Status bar widget view
StudyTrackerStore.qml   Shared singleton for timer state, history & data.json persistence
NotionSyncService.qml   Shared singleton for Notion sync transport, config & queue storage
Panel.qml               Main panel UI (Focus tab & shell)
StatsTab.qml            Statistics tab (consistency, subject donut & depth)
NotionTab.qml           Notion session logs, local notes & connection setup tab
TagMenu.qml             Floating subject search/create/archive menu
ColorPicker.qml         Subject color picker (swatches, HSV sliders & hex)
BoundedTextField.qml    Async byte- and duration-bounded clipboard paste TextField
Segmented.qml           Segmented control component
ValueStepper.qml        Compact +/- stepper component
Model.js                Timer, stats & heatmap logic
Notion.js               Notion API payload, schema, reconciliation & queue logic
qmldir                  QML module & singleton declarations
sounds/                 Bundled break-end alert chime
manifest.json           Plugin manifest
test.js                 Tests
preview.png             Panel screenshot
notion_sync_database.png Notion database screenshot
```

## Development

This project was fully built with AI assistance. Tested through daily use, no formal review of the code.

## License

[MIT](LICENSE)
