# Chrome Web Store Listing — Language Player for Netflix

> Last Updated: 2026-12-24

## Store Listing

**Extension Name** [REQUIRED]
`Language Player for Netflix` (unified across `_locales/en` and `_locales/ko`)

**Short Description** [REQUIRED]
- English (`_locales/en`, 124 / 132 chars):
  `Dual subtitles, interactive chunk lookup, side panel transcript, bookmarks & AI sync for Netflix language study & shadowing.`
- Korean (`_locales/ko`, 82 / 132 chars):
  `넷플릭스(Netflix) 이중 자막, 청크 호버 사전, 자막 클릭 1회 재생, 북마크·AI 싱크로 영어 공부와 쉐도잉을 돕는 언어 학습 플레이어입니다.`

**Detailed Description (English — `en` Locale)** [REQUIRED]
What's New (Recent Versions):
- v1.3.6: Fixed missing underlines after manual `Alt(Option)+Hover` lookups (in-place promotion of filter-hidden AI/fallback chunks to user-protected chunks, guaranteed promotion even if the cursor drifts mid-lookup, and `_lastPromotedWordKey` + active-hover safety guards); added Side Panel `Space` (play/pause) and hover modifier (`Alt`/`Shift`/`Control` via `event.key` & `event.code`) forwarding plus automatic pointer focus release (`focus-guard.js`) so shortcuts work immediately after clicking switches, dropdowns, or sliders without clicking empty space; snapped multi-word chunk space-gap `Alt(Option)+Hover` to adjacent words, kept single-word popups open after releasing `Alt`, added compact `[ word | means | image ]` fallback popups when API key is missing or lookup fails; and upgraded Rhythm Engine with `playbackRate`-scaled transitions (`45–160ms`) and natural 2-speaker line-break pause weighting.
- v1.3.5: Eliminated conflicts between Chunk Mode hover auto-pause and click-to-replay one-shot playback—unified pointer/click interception across the entire primary subtitle hitbox (including the extended hover cushion), cancelled pending hover timers immediately on `pointerdown`, suppressed hover pause/popup collisions while a 1-shot replay is active (keeping Rhythm pulse intact), added a paused-seek frame-safety nudge (`+0.06s`, capped at 25% of cue span) so 23.976fps PTS rounding never drops the active subtitle, and highlighted clicked transcript rows immediately in the Side Panel.
- v1.3.4: Added **Rhythm (Stress & Timing Visualization)** mode under `Style > Rhythm` (0ms local English prosody engine highlighting stressed beats with a borderless semi-transparent box and smooth zero-reflow GPU pulse, toggleable via `N`, with 3 modes, 4 real-time sliders, and automatic pause when primary subtitles are off/hidden). Also upgraded `/` (Repeat Subtitle) to 1-shot cue replay with clean auto-pause at line end, added Side Panel focused hotkey forwarding and OS key-repeat throttling (`220ms`), auto-released seek anchors once settled, and skipped full-snapshot IPC on slider drags for buttery-smooth controls.

Turn Netflix into a dedicated player for language study, language learning, and shadowing with dual custom subtitles, interactive English chunk lookup, an interactive side panel transcript, subtitle bookmarks, and 0.01-second AI auto-sync.

Key Features:
- Dual & Bilingual Subtitles & Rhythm Visualization: Display two subtitle languages at once with independent size, color, font weight, shadow, background opacity, line wrap, and vertical position controls, or drag subtitles directly over the video. Enable optional **Rhythm Mode** (`Style > Rhythm` or press `N`) for 0ms offline English stress-and-timing visualization (borderless box glide & subtle zero-reflow pulse on stressed beats, 3 modes, 4 fine-tuning sliders, zero API usage).
- Interactive Chunk Mode & Hover Speech-Bubble Lookup: Automatically highlights key phrasal verbs, idioms, natural spoken expressions, vivid hyphenated compounds, and famous cultural references using a quota-friendly sliding window and a compact model-agnostic local cache (up to 150–200 episodes within 7.5MB, with a built-in offline fallback dictionary and multi-layer API quota guards). Customize displayed chunk categories anytime with 0ms real-time presets (All / Immersion / Core Idioms / Custom) without re-calling the API. Rewatching a cached episode prompts a quick modal to continue analyzing remaining lines, reuse saved chunks read-only, or re-analyze from scratch. Hovering near the subtitle pauses playback automatically and reveals a speech-bubble popup with concise English definitions and instant forced-English Google "means" and image lookup (with dedicated single-tab reuse). Hold Alt (Option on macOS) over any word—even inside a chunk—to inspect its contextual meaning and immediately promote standalone words, compounds, or separable phrasal verbs into persistent chunks; hold Shift + Hover to remove unwanted chunks; or hold Ctrl + Hover to clear a word/chunk's cache for fresh Alt(Option)+Hover re-analysis.
- One-Shot Subtitle Replay (`/` & Click-to-Replay): Press `/` to repeat the current subtitle once and auto-pause cleanly at the end of the line (or click any primary subtitle directly over the video in Chunk Mode)—ideal for focused listening and shadowing.
- Bilingual UI (English & Korean): Automatically adapts the entire Side Panel, overlays, modals, tooltips, notices, and context menus to Chrome's UI language (`ko` for Korean, `en` default for English and all other locales).
- Interactive Side Panel Transcript: Follow the full episode subtitle list beside the video with 0.01-second timestamps, a 3-step text size slider, display-only chunk dotted underlines, live footer AI/local chunk stats toggle (`%` ↔ count), centered auto-scroll, soft edge fade, instant click-to-seek, and built-in text search (Cmd+F / Ctrl+F).
- Subtitle Bookmarks & Shadowing One-Shot Replay: Star useful sentences while watching (press B) and toggle Bookmark Filter (press V) to practice only saved lines. Clicking or stepping through bookmarked lines plays each sentence (including immediately consecutive bookmarked lines) once and pauses cleanly at the end—ideal for shadowing practice.
- Subtitle-Level Navigation & Custom Hotkeys: Jump to previous (`,`), 1-shot repeat (`/`), or next (`.`) subtitles, toggle AI Chunk Mode (`C`), toggle Rhythm Mode (`N`), toggle subtitle visibility, nudge subtitle height, and fine-tune sync without interfering with Netflix default controls—even while the Side Panel has focus. All 16 in-player shortcuts work reliably across English and Korean keyboards and can be customized or disabled in the Hotkeys tab. Global extension shortcuts (Toggle Extension On/Off, Open/Close Side Panel, Run AI Auto-Sync) can also be freely customized anytime at `chrome://extensions/shortcuts`.
- Precision Manual & Optional AI Auto-Sync: Adjust timing in 0.10s or 0.01s increments, sync a line to the current moment in one click, or enable optional Gemini AI Auto-Sync using your own API key to align subtitles to speech automatically.

How to Use:
1. Open any movie or episode on Netflix.
2. Click the Language Player button at the top-right of the video (or press your Side Panel shortcut) to open the Side Panel, or click the Chunk button right below it (or press C) to toggle Chunk Mode.
3. Choose your primary and secondary subtitle languages in the Style tab and customize appearance or hotkeys anytime.
4. Optional: Enter your own Google Gemini API key(s) in the API tab (`AI Sync` / `AI Chunk`, with a direct link to Google AI Studio) to enable 0.01-second AI Auto-Sync and AI-powered chunk & contextual word lookup.

Privacy & Independence:
All settings, bookmarks, chunk cache, and your optional API keys stay locally on your device. No developer servers or analytics are used. Audio sampling or text chunk requests occur only when you explicitly enable those optional features with your own Google Gemini API key and are sent directly to Google's official Gemini API.
This extension is an independent tool and is not affiliated with, endorsed by, or sponsored by Netflix.

---

**상세 설명 (한국어 — `ko` 로캘)**
최근 업데이트 (버전별 개선 사항):
- v1.3.6: 수동 `Alt(Option)+호버` 후 점선 밑줄이 누락되던 문제를 해결했습니다(청크 필터로 숨겨진 AI/폴백 청크의 제자리 `user` 승격, 조회 중 커서 이탈 시에도 승격 완료 보장, 승격 직후 미세 이동 재조회 방지 및 타 호버 보호). 또한 사이드 패널 포커스 상태에서 `Space`(재생/일시정지)·수식키(`Alt`/`Shift`/`Control`) 전달과 포인터 조작 컨트롤 자동 포커스 해제(`focus-guard.js`)를 추가해 스위치·드롭다운·슬라이더 클릭 직후 여백 클릭 없이 단축키가 즉시 동작하며, 다단어 청크 공백 `Alt` 인접 단어 스냅, `Alt` 해제 시 단일 단어 팝업 유지, API 키 미설정/오류 시 컴팩트 `[ 단어 | means | 이미지 ]` 검색 폴백, 배속(`playbackRate`) 비례 리듬 전환(`45~160ms`) 및 2인 화자 줄바꿈 휴지 보정을 적용했습니다.
- v1.3.5: 청크 모드 호버 자동 일시정지와 자막 좌클릭 1회 재생 간 충돌 해소 — 클릭·포인터 차단을 자막 확장 호버 쿠션 포함 전체 레이어(`layerEl`)로 통일하고, `pointerdown` 시 호버 대기 타이머를 즉시 취소하며, 1회 재생 중 호버 재일시정지·팝업 간섭을 차단해 리듬 펄스가 끊기지 않도록 개선했습니다. 또한 일시 정지 상태에서 자막 리스트 클릭 또는 `,`/`.` 이동 시 23.976fps 프레임 반올림으로 자막이 누락되지 않도록 프레임 안전 오프셋(`+0.06s`)과 사이드 패널 행 즉시 하이라이트를 적용했습니다.
- v1.3.4: **리듬(강세·운율 시각화)** 모드 신규 추가 (`[스타일] > [리듬]` 3분할 서브탭 · 단축키 `N`, API 비용 0원의 순수 로컬 영어 강세·타이밍 엔진, 무테 반투명 강조 박스와 줄 흔들림 없는 GPU 미세 펄스, 3가지 동작 방식 및 4종 슬라이더, 주 자막 꺼짐/가림 연동 자동 일시 중지). 또한 **`/` 자막 반복 1회 재생 후 자동 일시 정지**, 사이드 패널 포커스 중 단축키 전달, OS 키 꾹 누름 스로틀(`220ms`), 시크 안착 후 앵커 자동 해제 및 슬라이더 드래그 경량화를 적용했습니다.

넷플릭스(Netflix) 시청 중 영어 공부와 외국어 언어 학습·쉐도잉을 돕는 이중 자막(통합 자막), 영어 청크 호버 사전, 자막 클릭 1회 재생, 사이드 패널 대본, 북마크 구간 반복, 0.01초 정밀 AI 자동 싱크 플레이어입니다.

주요 기능:
- 이중 자막(통합 자막) · 자유 스타일 · 리듬 시각화: 주 자막과 보조 자막을 동시에 띄우고 크기, 색상, 굵기, 그림자, 배경 투명도, 줄바꿈, 세로 위치를 각각 조절하거나 영상 위에서 직접 드래그해 배치할 수 있습니다. `[스타일] > [리듬]`(또는 단축키 `N`)에서 **리듬(강세·운율) 시각화**를 켜면 API 호출 없이 영어 강세 단어에 무테 강조 박스와 줄바꿈 흔들림 없는 GPU 미세 펄스를 실시간으로 표시해 원어민 억양·리듬 감각 훈련을 돕습니다.
- 영어 청크 모드 & 말풍선 호버 사전: 2~3분 슬라이딩 윈도우 AI 분석(모델 무관 7.5MB 컴팩트 영구 캐시 최대 150~200편 · 내장 구동사 폴백 사전 · 다중 API 한도 누수 차단)으로 핵심 구동사, 관용구, 짧은 구어 표현·하이픈 복합어, 유명인, 알아두면 좋은 사물 어휘에 밑줄을 표시합니다. `[API] > [AI 청크]` 탭의 `청크 표시 필터`(전체 / 실전 몰입 / 핵심 숙어 / 사용자 지정)로 API 재호출 없이 0ms로 표시 유형을 자유롭게 조절할 수 있으며, 저장된 캐시가 있는 에피소드 재시청 시 확인 모달에서 `이어서 청크 분석` · `기존 청크 사용` · `다시 청크 분석`을 바로 선택할 수 있습니다. 자막 영역에 마우스를 올리면 영상이 자동 일시정지되고 말풍선 팝업으로 1줄 영문 뜻과 강제 영문 Google 뜻(`means`)·이미지 검색(전용 탭 1개 재사용)을 바로 열 수 있습니다. `Alt`(`Option`) + 호버로 단어·복합어·분리 구동사를 분석해 즉시 청크로 승격·저장하고, `Shift` + 호버로 청크를 즉시 제거하며, `Ctrl` + 호버로 선택 구간의 캐시를 비운 뒤 `Alt`(`Option`) + 호버로 재분석할 수 있습니다.
- 자막 1회 반복 재생 (`/` & 자막 좌클릭): `/` 단축키를 누르거나 청크 모드에서 영상 위 주 자막을 좌클릭하면 해당 대사만 1회 재생한 뒤 끝에서 자동으로 멈춰 쉐도잉·리스닝 반복에 편리합니다.
- 다국어 UI 자동 전환(한국어 / 영어): 크롬 브라우저 언어 설정에 따라 사이드 패널, 재시청 모달, 토스트 알림, 툴팁, 우클릭 메뉴 전체가 한국어 또는 영어(기본)로 자동 전환됩니다.
- 실시간 사이드 패널 대본 & 검색: 영상 옆 사이드 패널에서 3단계 글자 크기 슬라이더(`Aa`), 청크 점선 밑줄, 하단 AI/로컬 청크 통계(`%` ↔ `개수` 전환), 정중앙 자동 스크롤과 상·하단 부드러운 블러 처리가 적용된 대본을 보며 클릭으로 즉시 이동하고, 검색(`Cmd+F` / `Ctrl+F`)으로 원하는 표현을 바로 찾을 수 있습니다.
- 자막 북마크 & 쉐도잉 1회 구간 재생: 시청 중 단축키(`B`)나 별표 버튼으로 중요한 표현을 북마크하고, 북마크 필터(`V`)로 모아 복습할 수 있습니다. 북마크 목록에서 대사를 클릭하거나 앞/뒤로 이동하면 바로 이어지는 연속 북마크 대사까지 1회 재생한 뒤 끝에서 자동으로 멈춥니다.
- 자막 단위 탐색 & 한/영 무관 단축키: 이전(`,`) / 1회 반복(`/`) / 다음(`.`) 자막 이동, AI 청크 On/Off(`C`), 리듬 모드 On/Off(`N`), 자막 가리기, 높이 조절, 싱크 조절 등 16종 단축키가 한/영 입력기 상태 및 사이드 패널 포커스 여부와 무관하게 동작하며 `[단축키]` 탭에서 모두 원하는 키로 바꿀 수 있습니다. 또한 **앱 활성화(ON/OFF), 설정 사이드 패널 열기/닫기, AI 자동 싱크 실행** 등 전역 단축키는 크롬 주소창의 **`chrome://extensions/shortcuts`** 에서 자유롭게 설정·변경할 수 있습니다.
- 수동 싱크 & 선택형 AI 자동 싱크: 0.10초/0.01초 단위 수동 보정은 물론, 본인의 Google Gemini API 키를 등록하면 음성 분석 기반 0.01초 정밀 AI 자동 싱크를 사용할 수 있습니다.

개인정보 및 안내:
모든 설정, 북마크, 청크 캐시, 선택 입력 API 키는 사용자 기기 내부에만 저장되며 개발자 서버나 추적 도구를 사용하지 않습니다. 본 확장 프로그램은 독립적으로 제작된 비공식 도구이며 Netflix와 제휴·승인 관계가 없습니다.

**Category** [REQUIRED]
Education (or Productivity — pick `Education` / `교육` if available, otherwise `Productivity` / `생산성`)

**Single Purpose** [REQUIRED]
Provides dual custom subtitles, interactive English chunk hover lookup and one-shot replay, an interactive subtitle side panel with bookmarks, and optional audio-based subtitle sync for language learning on Netflix.

**Primary Language** [REQUIRED]
Korean (한국어) — English listing also provided above (add both locales in CWS dashboard if desired)

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 | ✅ Ready | `store-assets/slide-1-dual-subtitles.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 | ✅ Ready | `store-assets/slide-2-chunk-hover.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 | ✅ Ready | `store-assets/slide-3-bookmarks-replay.png` |
| Screenshot 4 [RECOMMENDED] | 1280×800 | ✅ Ready | `store-assets/slide-4-ai-sync-hotkeys.png` |
| Screenshot 5 [RECOMMENDED] | 1280×800 | ✅ Ready | `store-assets/slide-5-sliding-window-ui.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 | ✅ Ready | `store-assets/promo-tile-A-brand-hero.png` (alt: `promo-tile-B-ui-preview.png`) |

---

## Permissions Justification

| Permission | Type | Justification (Copy directly into CWS Privacy tab) |
| --- | --- | --- |
| `storage` | permissions | Stores user subtitle styling preferences, custom keyboard shortcuts, per-episode subtitle bookmarks, cached AI sync offsets, per-episode compact cached chunk analysis (byte-budgeted LRU up to 200 episodes / 7.5MB max), chunk display filter presets, optional Gemini API keys locally in `chrome.storage.local`, and a session-only search tab ID in `chrome.storage.session`. |
| `sidePanel` | permissions | Displays the interactive subtitle transcript, bookmark filter, style controls, hotkey editor, and AI Sync / Chunk API settings in Chrome's Side Panel scoped exclusively to Netflix tabs. |
| `tabs` | permissions | Detects when the active tab is on `netflix.com` to automatically enable/disable the tab-scoped Side Panel, routes messages between the Side Panel and the active Netflix playback tab, and opens or reuses a Google Search tab directly beside the active Netflix tab when the user clicks a lookup button or context menu item. |
| `tabCapture` | permissions | Only when the user explicitly enables and triggers the optional AI Auto-Sync feature, captures an 8.5-second audio sample from the active Netflix tab to align subtitle timestamps to spoken dialogue. Audio is never saved and capture stops immediately after analysis. |
| `offscreen` | permissions | Hosts a temporary offscreen audio processing context required in Manifest V3 to read the 8.5-second `tabCapture` audio stream when the user runs optional AI Auto-Sync. Closed automatically as soon as capture finishes. |
| `contextMenus` | permissions | Adds a single localized right-click context menu item ("Search Google Images for '%s'" / "Google 이미지에서 '%s' 검색") scoped strictly to Netflix pages and the extension's Side Panel so learners can visually look up selected subtitle words. |
| `https://www.netflix.com/*` | host_permissions | Injects the custom dual-subtitle overlay, interactive chunk hover popup, reads subtitle tracks via Netflix's player bridge for the side panel transcript, and connects subtitle-level playback/seek controls on Netflix playback pages. Does not run on any other website. |
| `https://*.nflxvideo.net/*` | host_permissions | Fetches the user's selected primary and secondary TTML/WebVTT subtitle files directly from Netflix's official subtitle CDN so both languages can be displayed simultaneously in the custom dual-subtitle overlay and side panel transcript. |
| `https://generativelanguage.googleapis.com/*` | host_permissions | Sends temporary 8.5-second audio + nearby subtitle text (when user explicitly runs optional AI Auto-Sync) or sliding-window subtitle text / hovered word (when user explicitly enables optional Chunk Mode with their own API key) directly to Google's official Gemini API. |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** Yes (only optional user-triggered AI Auto-Sync or Chunk Mode with user's own API key transmits temporary audio or subtitle text directly to Google Gemini API; all other data stays local)

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
| --- | --- | --- | --- | --- |
| Personally identifiable info | No | No | — | No |
| Health info | No | No | — | No |
| Financial info | No | No | — | No |
| Authentication info | No (user's own Gemini API keys are stored locally only and sent only to Google Gemini API as auth header) | Only to `generativelanguage.googleapis.com` when user enables AI Auto-Sync or Chunk Mode | Authenticate user's optional Gemini API call | No |
| Personal communications | No | No | — | No |
| Location | No | No | — | No |
| Web history | No | No | — | No |
| User activity | No | No | — | No |
| Website content | Yes (temporarily when optional AI Auto-Sync or Chunk Mode with API key is enabled) | Temporary 8.5s tab audio or subtitle lines / hovered word sent directly to Google Gemini API on explicit user action | Compute 0.01s subtitle timing offset or extract English learning chunks/meanings | Sent directly to Google Gemini API only; no developer server, no other third parties |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

---

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
`https://github.com/stockerman7/language-player-for-netflix/blob/main/PRIVACY.md`

*(Note: Ensure the GitHub repository is **Public** so the Chrome Web Store review team can open the URL without logging in!)*

---

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name** [REQUIRED]
stockerman7

**Contact Email** [REQUIRED]
stockerman7@gmail.com

**Support URL / Email** [RECOMMENDED]
https://github.com/stockerman7/language-player-for-netflix/issues

**Homepage URL** [RECOMMENDED]
https://github.com/stockerman7/language-player-for-netflix

---

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.3.6 | 2026-12-24 | Fixed missing underlines after manual `Alt(Option)+Hover` (in-place promotion of filter-hidden AI/fallback chunks to `source: 'user'`, guaranteed promotion after lookup with `_ensureChunkCacheHydrated()` preflight, `_lastPromotedWordKey` micro-move guard, and active-hover-safe `force` refresh branching); added Side Panel `Space` (`DLP_TOGGLE_PLAY_PAUSE`, including non-editable `keyup` guard) and modifier (`Alt`/`Shift`/`Control` via `event.key` & `event.code`) forwarding; added `src/sidepanel/focus-guard.js` (`attachSidePanelPointerAutoBlur`) to auto-blur pointer-activated buttons, switches, checkboxes, `<select>` changes, and slider drags while preserving keyboard navigation and text inputs; added `pointermove` immediate `Alt` handling, `elementFromPoint` token recovery, multi-word chunk space-gap snapping, single-word popup retention on `Alt` release, popup-enter dwell cancel, and compact `showWordFallback()` popups; upgraded Rhythm Engine with `playbackRate`-scaled transitions (`--dlp-rhythm-transition-ms`, `45–160ms`) and 2-speaker `\n-` line-break pause weighting (75/75 unit tests passing). | Ready for Upload |
| 1.3.5 | 2026-12-20 | Eliminated Chunk Mode hover auto-pause vs. click-to-replay 1-shot playback conflicts: unified pointer/click interception across the full primary subtitle `layerEl` (including `::after` hover cushion), cancelled hover/dwell timers immediately on `pointerdown`, suppressed hover pause/popup interference while 1-shot replay is active (`_suppressHoverDuringReplay` + `if (this._activeClipStop) return false` guard) preserving Rhythm pulse, added paused-seek frame-safety nudge (`_resolveSeekTimeForCue`: `+0.06s`, capped at 25% of cue span), and triggered immediate Side Panel row highlight (`setActiveIndex`) on click (70/70 unit tests passing). | Superseded by 1.3.6 |
| 1.3.4 | 2026-12-20 | Added **Rhythm (Prosody — Stress & Timing Visualization)** (`src/core/prosody.js`, `[스타일]` 3-way subtab `• 주 자막 \| • 보조 자막 \| • 리듬`, borderless Netflix Red highlight box + zero-reflow GPU pulse, 3 modes, 4 sliders, primary-off/hidden auto-pause note, `N` hotkey), upgraded `/` (repeat) to 1-shot cue replay with auto-pause at `cue.end - 0.025s` and follow-up `/`/`,`/`.`/`Space` continuity, added `,`/`.`/left-click/bookmark-clip rhythm pulse landing guard, auto-released seek anchor after landing, added `event.repeat` `220ms` throttle + `NON_REPEATABLE_ACTIONS`, Side Panel focused hotkey forwarding (`DLP_HOTKEY_ACTION`), skipped full cue-snapshot IPC on pure style/rhythm slider drags, and expanded i18n (`369/369` keys) & unit tests (`70/70` passing). | Superseded by 1.3.5 |
| 1.3.3 | 2026-12-19 | Hardened MV3 Service Worker, Content Script, and Offscreen callbacks: serialized `registerContextMenus()` with `contextMenuRegisterChain` and consumed `chrome.runtime.lastError` to eliminate duplicate-ID errors, attached `.catch(() => {})` on `chrome.sidePanel.setOptions(...)` while preserving user gesture, added synchronous `aiSyncInFlight` lock for `runAiAutoSync` / `DLP_ANALYZE_AI_SYNC_CLIP`, and wrapped async listeners/messages with `try/catch` + `safeSendResponse` (59/59 unit tests passing). | Superseded by 1.3.4 |
| 1.3.2 | 2026-12-17 | Instant Side Panel initial synchronous snap eliminating `00:00` flash (`ResizeObserver`, `.dlp-cue-list.is-initial-positioning`, parallel `SidePanelController.init()` IPC, `destroy()` cleanup on close), synchronous bookmark-filter-off recovery across dialogue gaps and sequential cue loading, unified Category D Chunk Display Filter label (`Advanced Vocab · Uncommon Words` / `고급 어휘 · 생소한 단어`), and updated `apiChunkFilterFreeHint` copy (59/59 unit tests passing). | Superseded by 1.3.3 |
| 1.3.1 | 2026-12-14 | Sync-invariant `cue.id` (`baseStart\|baseEnd\|text`) with automatic legacy shifted chunk cache migration (`reconcileShiftedChunkCache`), zero-delay Side Panel chunk underlines (`_lastPushedChunkCueSig` + reference detection), Side Panel `_cuesSignature` fix preventing `.dlp-cue-time-orig` inversion on AI Sync toggles, 1:1 header-switch linkage for `[API]` subtab status dots, `[자막]` tab `List Display` (`secondary-list-option`) migrated into the sequential notice stack below the single-row toolbar divider, unified hover styles without border flashes across Style/API tabs, and updated AI Auto-Sync OFF status copy (58/58 unit tests passing). | Superseded by 1.3.2 |
| 1.3.0 | 2026-12-13 | Initial Chrome Web Store release at full `v1.3.0` parity: dual custom subtitles with live drag positioning & collision avoidance, Netflix Cadmium subtitle & seek bridge, interactive English Chunk Mode with 2–3 min sliding-window Gemini analysis & 7.5MB compact model-agnostic LRU cache (up to 200 episodes) + built-in offline fallback dictionary, 0ms real-time Chunk Display Filter (`All` / `Immersion` default / `Core Idioms` / `Custom`), rewatch cached-chunk confirmation modal, `Alt(Option)+Hover` contextual lookup & compound/separable phrasal verb promotion, `Shift+Hover` chunk removal, `Ctrl+Hover` targeted cache clear for re-analysis, click-to-replay 1-shot subtitle playback, interactive Side Panel transcript with 3-step `Aa` text size slider, display-only chunk underlines & footer AI/local stats toggle, subtitle bookmarks (`B`/`V`) with contiguous one-shot replay, 15 IME-independent hotkeys (including `C` for Chunk Mode), optional 0.01s Gemini AI Auto-Sync, automatic focus recovery, full `en`/`ko` `chrome.i18n` localization (343/343 keys), and 56/56 passing unit tests. | Superseded by 1.3.1 |

---

## Review Notes

### Known Issues / Limitations
- Reviewers testing on Netflix require an active Netflix subscription to play video; provide clear screenshots showing dual subtitles + side panel + chunk hover lookup + bookmark replay so reviewers can verify functionality quickly.
- Both AI Auto-Sync and AI Chunk Analysis are completely optional (OFF by default) and require the user's own Gemini API key. Chunk Mode also works offline with its built-in English phrasal-verb/idiom dictionary when no API key is entered.
